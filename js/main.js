'use strict';

/* ============================================================
    Лабораторная работа № 10. Промисы и async/await.
    Вариант 12 (продвинутый): панель мониторинга производственной
    линии. Очередь с ограничением параллелизма, AbortController,
    retry с экспоненциальной задержкой, мягкая деградация,
    сравнение Promise.all и Promise.allSettled, замер
    последовательного и параллельного выполнения, кэш Map с TTL.
   ============================================================ */

/* ---------- Вспомогательные функции ---------- */

function log(outputId, message, isError = false) {
    const el = document.getElementById(outputId);
    el.textContent += message + '\n';
    el.classList.toggle('output--error', isError);
}

function clearOutput(outputId) {
    const el = document.getElementById(outputId);
    el.textContent = '';
    el.classList.remove('output--error');
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/* ---------- Имитация запроса состояния станка ---------- */

/**
 * @param {string} machineId - ID станка
 * @param {number} delay - задержка ответа, мс
 * @param {AbortSignal} [signal] - сигнал отмены
 * @returns {Promise<{machineId: string, state: string, load: number}>}
 */
function fetchMachineState(machineId, delay = 500, signal) {
    return new Promise((resolve, reject) => {
        if (signal && signal.aborted) {
            reject(new DOMException('Запрос отменён', 'AbortError'));
            return;
        }

        const timer = setTimeout(() => {
            if (machineId.startsWith('bad-')) {
                reject(new Error(`Станок ${machineId} недоступен`));
                return;
            }
            resolve({
                machineId,
                state: Math.random() > 0.5 ? 'работает' : 'ожидание',
                load: Number((Math.random() * 100).toFixed(1))
            });
        }, delay);

        if (signal) {
            signal.addEventListener('abort', () => {
                clearTimeout(timer);
                reject(new DOMException('Запрос отменён', 'AbortError'));
            });
        }
    });
}

/* ---------- Очередь с ограничением параллелизма ---------- */

/**
 * Выполняет задачи с ограничением числа одновременно выполняемых.
 * @param {Array<() => Promise<any>>} tasks - массив функций, возвращающих промис
 * @param {number} limit - максимальное число параллельных задач
 * @returns {Promise<Array<any>>}
 */
async function runWithLimit(tasks, limit) {
    const results = new Array(tasks.length);
    let nextIndex = 0;

    async function worker() {
        while (nextIndex < tasks.length) {
            const current = nextIndex;
            nextIndex += 1;
            results[current] = await tasks[current]();
        }
    }

    const workers = [];
    for (let i = 0; i < Math.min(limit, tasks.length); i += 1) {
        workers.push(worker());
    }
    await Promise.all(workers);
    return results;
}

/* ---------- Retry с экспоненциальной задержкой ---------- */

/**
 * @param {Function} requestFn - функция, возвращающая промис
 * @param {number} attempts - число попыток
 * @param {number} baseDelay - базовая задержка, мс
 * @returns {Promise<any>}
 */
async function withExponentialRetry(requestFn, attempts = 4, baseDelay = 300) {
    let lastError;
    for (let i = 1; i <= attempts; i += 1) {
        try {
            return await requestFn();
        } catch (error) {
            lastError = error;
            const delay = baseDelay * 2 ** (i - 1);
            console.warn(`Попытка ${i}/${attempts} не удалась: ${error.message}. Пауза ${delay} мс`);
            if (i < attempts) {
                await sleep(delay);
            }
        }
    }
    throw lastError;
}

/* ---------- Кэш Map с TTL ---------- */

class TtlCache {
    constructor(ttlMs) {
        this.ttlMs = ttlMs;
        this.store = new Map();
    }

    get(key) {
        const entry = this.store.get(key);
        if (!entry) return undefined;
        if (Date.now() > entry.expiresAt) {
            this.store.delete(key);
            return undefined;
        }
        return entry.value;
    }

    set(key, value) {
        this.store.set(key, { value, expiresAt: Date.now() + this.ttlMs });
    }

    clear() {
        this.store.clear();
    }
}

const stateCache = new TtlCache(5000);

/* ============================================================
    1. Очередь запросов с ограничением параллелизма
   ============================================================ */
document.getElementById('btn-queue').addEventListener('click', async () => {
    const btn = document.getElementById('btn-queue');
    btn.disabled = true;
    clearOutput('output-queue');
    const start = performance.now();

    const machines = ['M-01', 'M-02', 'M-03', 'M-04', 'M-05', 'M-06', 'M-07', 'M-08'];
    const tasks = machines.map((id) => () => fetchMachineState(id, 400));

    try {
        log('output-queue', 'Запуск очереди: 8 станков, лимит параллелизма 3...');
        const results = await runWithLimit(tasks, 3);
        const elapsed = Math.round(performance.now() - start);
        results.forEach((r) => {
            log('output-queue', `${r.machineId}: ${r.state}, загрузка ${r.load}%`);
        });
        log('output-queue', `Всего времени: ${elapsed} мс`);
    } catch (error) {
        log('output-queue', `Ошибка: ${error.message}`, true);
    } finally {
        btn.disabled = false;
    }
});

/* ============================================================
    2. Отмена через AbortController
   ============================================================ */
let activeController = null;

document.getElementById('btn-abort-start').addEventListener('click', async () => {
    const startBtn = document.getElementById('btn-abort-start');
    const cancelBtn = document.getElementById('btn-abort-cancel');
    startBtn.disabled = true;
    cancelBtn.disabled = false;
    clearOutput('output-abort');

    activeController = new AbortController();
    try {
        log('output-abort', 'Запущен долгий запрос (2 с)...');
        const data = await fetchMachineState('M-long', 2000, activeController.signal);
        log('output-abort', `Успех: ${data.machineId} — ${data.state}`);
    } catch (error) {
        if (error.name === 'AbortError') {
            log('output-abort', 'Запрос отменён пользователем', true);
        } else {
            log('output-abort', `Ошибка: ${error.message}`, true);
        }
    } finally {
        startBtn.disabled = false;
        cancelBtn.disabled = true;
        activeController = null;
    }
});

document.getElementById('btn-abort-cancel').addEventListener('click', () => {
    if (activeController) {
        activeController.abort();
    }
});

/* ============================================================
    3. Retry с экспоненциальной задержкой
   ============================================================ */
document.getElementById('btn-retry').addEventListener('click', async () => {
    const btn = document.getElementById('btn-retry');
    btn.disabled = true;
    clearOutput('output-retry');

    let attempt = 0;
    try {
        log('output-retry', 'Запрос нестабильного станка (до 4 попыток, экспоненциальная пауза)...');
        const data = await withExponentialRetry(async () => {
            attempt += 1;
            if (attempt < 3) {
                throw new Error(`Станок не отвечает (попытка ${attempt})`);
            }
            return fetchMachineState('M-unstable', 300);
        }, 4, 300);
        log('output-retry', `Успех с попытки ${attempt}: ${data.machineId} — ${data.state}`);
    } catch (error) {
        log('output-retry', `Все попытки исчерпаны: ${error.message}`, true);
    } finally {
        btn.disabled = false;
    }
});

/* ============================================================
    4. Сравнение Promise.all и Promise.allSettled
   ============================================================ */
document.getElementById('btn-compare').addEventListener('click', async () => {
    const btn = document.getElementById('btn-compare');
    btn.disabled = true;
    clearOutput('output-compare');

    const ids = ['M-01', 'bad-02', 'M-03'];

    try {
        log('output-compare', 'Promise.all на наборе с ошибкой:');
        await Promise.all(ids.map((id) => fetchMachineState(id, 400)));
    } catch (error) {
        log('output-compare', `Promise.all отклонён: ${error.message}`, true);
    }

    try {
        log('output-compare', '\nPromise.allSettled на том же наборе:');
        const settled = await Promise.allSettled(ids.map((id) => fetchMachineState(id, 400)));
        settled.forEach((result, index) => {
            if (result.status === 'fulfilled') {
                const r = result.value;
                log('output-compare', `[${index}] OK: ${r.machineId} — ${r.state}`);
            } else {
                log('output-compare', `[${index}] FAIL: ${result.reason.message}`, true);
            }
        });
    } finally {
        btn.disabled = false;
    }
});

/* ============================================================
    5. Последовательно vs параллельно
   ============================================================ */
document.getElementById('btn-bench').addEventListener('click', async () => {
    const btn = document.getElementById('btn-bench');
    btn.disabled = true;
    clearOutput('output-bench');

    const ids = ['M-01', 'M-02', 'M-03', 'M-04'];
    const delay = 500;

    try {
        log('output-bench', 'Последовательное выполнение...');
        const seqStart = performance.now();
        for (const id of ids) {
            await fetchMachineState(id, delay);
        }
        const seqTime = Math.round(performance.now() - seqStart);

        log('output-bench', 'Параллельное выполнение (Promise.all)...');
        const parStart = performance.now();
        await Promise.all(ids.map((id) => fetchMachineState(id, delay)));
        const parTime = Math.round(performance.now() - parStart);

        log('output-bench', `Последовательно: ${seqTime} мс`);
        log('output-bench', `Параллельно:     ${parTime} мс`);
        log('output-bench', `Выигрыш: ${seqTime - parTime} мс`);
    } finally {
        btn.disabled = false;
    }
});

/* ============================================================
    6. Кэширование в Map с TTL
   ============================================================ */
document.getElementById('btn-cache').addEventListener('click', async () => {
    const btn = document.getElementById('btn-cache');
    btn.disabled = true;
    clearOutput('output-cache');

    try {
        log('output-cache', 'Запрос M-cache (TTL 5 с)...');
        const cached = stateCache.get('M-cache');
        if (cached) {
            log('output-cache', `Из кэша: ${cached.machineId} — ${cached.state}, загрузка ${cached.load}%`);
        } else {
            const data = await fetchMachineState('M-cache', 600);
            stateCache.set('M-cache', data);
            log('output-cache', `Загружено с сервера: ${data.machineId} — ${data.state}, загрузка ${data.load}%`);
        }
    } finally {
        btn.disabled = false;
    }
});

document.getElementById('btn-cache-clear').addEventListener('click', () => {
    stateCache.clear();
    clearOutput('output-cache');
    log('output-cache', 'Кэш очищен');
});

/* ============================================================
    7. Мягкая деградация при частичных ошибках
   ============================================================ */
document.getElementById('btn-degrade').addEventListener('click', async () => {
    const btn = document.getElementById('btn-degrade');
    btn.disabled = true;
    clearOutput('output-degrade');

    const ids = ['M-01', 'bad-02', 'M-03', 'bad-04', 'M-05'];

    try {
        log('output-degrade', 'Загрузка линии (часть станков недоступна)...');
        const results = await Promise.allSettled(ids.map((id) => fetchMachineState(id, 500)));

        let okCount = 0;
        let failCount = 0;
        results.forEach((result, index) => {
            if (result.status === 'fulfilled') {
                okCount += 1;
                const r = result.value;
                log('output-degrade', `[${index}] OK: ${r.machineId} — ${r.state}, загрузка ${r.load}%`);
            } else {
                failCount += 1;
                log('output-degrade', `[${index}] FAIL: ${result.reason.message}`, true);
            }
        });

        if (okCount > 0) {
            log('output-degrade', `\nПанель работает в режиме деградации: доступно ${okCount} из ${ids.length} станков`);
        } else {
            log('output-degrade', '\nЛиния полностью недоступна', true);
        }
    } finally {
        btn.disabled = false;
    }
});
