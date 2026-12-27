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
    for
