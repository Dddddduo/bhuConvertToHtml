const DB_NAME = 'DocumentConverterDB';
const STORE_NAME = 'jsonStore';
const RECORD_ID = 'convertedJson';
// 初始化 IndexedDB
function openDB() {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, 1);

        request.onupgradeneeded = (event) => {
            const db = event.target.result;
            db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        };

        request.onsuccess = (event) => {
            resolve(event.target.result);
        };

        request.onerror = (event) => {
            reject(new Error('Failed to open database.'));
        };
    });
}

// 按 id 读取一条记录（convertedJson = 做题记录，attemptStats = 错题统计）
async function getStoreData(id) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
        const transaction = db.transaction([STORE_NAME], 'readonly');
        const store = transaction.objectStore(STORE_NAME);
        const request = store.get(id);

        request.onsuccess = () => {
            resolve(request.result ? request.result.data : null);
        };
        request.onerror = () => reject(new Error('Failed to get data.'));
    });
}

// 按 id 保存一条记录
async function saveStoreData(id, data) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
        const transaction = db.transaction([STORE_NAME], 'readwrite');
        const store = transaction.objectStore(STORE_NAME);
        const request = store.put({ id, data });

        request.onsuccess = () => resolve();
        request.onerror = () => reject(new Error('Failed to save data.'));
    });
}

// 获取做题记录
async function getJsonData() {
    return getStoreData(RECORD_ID);
}

// 保存做题记录
async function saveJsonData(data) {
    return saveStoreData(RECORD_ID, data);
}

// 删除做题记录
async function deleteJsonData() {
    const db = await openDB();
    return new Promise((resolve, reject) => {
        const transaction = db.transaction([STORE_NAME], 'readwrite');
        const store = transaction.objectStore(STORE_NAME);
        const request = store.delete(RECORD_ID);

        request.onsuccess = () => resolve();
        request.onerror = () => reject(new Error('Failed to delete data.'));
    });
}

// ---------------- 做题记录（按「章节@@题干」存答案，换题库不会再互相覆盖） ----------------
// 旧版把整份题库写在 convertedJson 里，每次点题库按钮都会用新解析的空题库把它覆盖掉，
// 所以「保存做题记录」看起来永远是坏的。现在答案单独存一份 answerMap，题库只作为快照。
const ANSWER_RECORD_ID = 'answerMap';
let answerMapCache = null;
let answerMapLoading = null;
let answerMapTimer = null;

function answerKeyOf(chapter, question) {
    const text = String(question && question.question || '').replace(/\s+/g, ' ').trim();
    return `${chapter}@@${text}`;
}

function normalizeAnswerMap(raw) {
    if (!raw || typeof raw !== 'object' || typeof raw.answers !== 'object' || !raw.answers) {
        return { version: 1, answers: {} };
    }
    raw.version = 1;
    return raw;
}

// 读一次缓存起来，后面的读写都走内存，避免每次点按钮都开一次事务
function loadAnswerMap() {
    if (!answerMapLoading) {
        answerMapLoading = getStoreData(ANSWER_RECORD_ID).then(saved => {
            answerMapCache = normalizeAnswerMap(saved);
            return answerMapCache;
        }).catch(err => {
            console.error('读取做题记录失败:', err);
            answerMapCache = { version: 1, answers: {} };
            return answerMapCache;
        });
    }
    return answerMapLoading;
}

function saveAnswerMapNow() {
    if (!answerMapCache) return Promise.resolve();
    if (answerMapTimer) { clearTimeout(answerMapTimer); answerMapTimer = null; }
    answerMapCache.updatedAt = Date.now();
    return saveStoreData(ANSWER_RECORD_ID, answerMapCache).catch(err => {
        console.error('保存做题记录失败:', err);
    });
}

// 提交一道题就记一道，不用等用户手动点保存
function rememberAnswer(chapter, question) {
    if (!question || !question.userAnswer) return;
    if (!answerMapCache) {
        loadAnswerMap().then(() => rememberAnswer(chapter, question));
        return;
    }
    const key = answerKeyOf(chapter, question);
    answerMapCache.answers[key] = {
        userAnswer: String(question.userAnswer).toUpperCase(),
        chooseRight: question.chooseRight,
        updatedAt: Date.now()
    };
    if (answerMapTimer) clearTimeout(answerMapTimer);
    answerMapTimer = setTimeout(() => { answerMapTimer = null; saveAnswerMapNow(); }, 300);
}

// 把当前 data 里所有作答收进 answerMap（点「保存做题记录」时做一次全量收口）
function harvestAnswers(data) {
    if (!answerMapCache) answerMapCache = { version: 1, answers: {} };
    let count = 0;
    Object.keys(data || {}).forEach(chapter => {
        const value = data[chapter];
        if (!value || typeof value !== 'object') return;
        Object.keys(value).forEach(type => {
            const list = value[type];
            if (!Array.isArray(list)) return;
            list.forEach(q => {
                if (!q || !q.userAnswer) return;
                answerMapCache.answers[answerKeyOf(chapter, q)] = {
                    userAnswer: String(q.userAnswer).toUpperCase(),
                    chooseRight: q.chooseRight,
                    updatedAt: Date.now()
                };
                count++;
            });
        });
    });
    return count;
}

// 重新解析题库后，把之前存过的作答按 key 合并回去；返回恢复的题数
function applyAnswersToBank(data) {
    if (!answerMapCache) return 0;
    const answers = answerMapCache.answers || {};
    let restored = 0;
    Object.keys(data || {}).forEach(chapter => {
        const value = data[chapter];
        if (!value || typeof value !== 'object') return;
        Object.keys(value).forEach(type => {
            const list = value[type];
            if (!Array.isArray(list)) return;
            list.forEach(q => {
                if (!q) return;
                const saved = answers[answerKeyOf(chapter, q)];
                if (!saved || !saved.userAnswer) return;
                q.userAnswer = saved.userAnswer;
                q.chooseRight = saved.chooseRight;
                restored++;
            });
        });
    });
    return restored;
}

// 清空某一套题库的作答（其他题库保留），返回清掉的题数（一道题只算一次）
function clearBankAnswers(data) {
    if (!answerMapCache) return 0;
    let cleared = 0;
    Object.keys(data || {}).forEach(chapter => {
        const value = data[chapter];
        if (!value || typeof value !== 'object') return;
        Object.keys(value).forEach(type => {
            const list = value[type];
            if (!Array.isArray(list)) return;
            list.forEach(q => {
                if (!q) return;
                const key = answerKeyOf(chapter, q);
                const hadSaved = !!(answerMapCache.answers && answerMapCache.answers[key]);
                const hadAnswer = !!q.userAnswer;
                if (hadSaved) delete answerMapCache.answers[key];
                if (hadAnswer) { q.userAnswer = ''; q.chooseRight = undefined; }
                if (hadSaved || hadAnswer) cleared++;
            });
        });
    });
    return cleared;
}

// 关标签页/刷新时把还没落库的那一次写入补上，避免最后一题丢
window.addEventListener('pagehide', () => {
    if (answerMapCache && answerMapTimer) saveAnswerMapNow();
});

const BANK_LABEL_ID = 'bankLabel';
async function saveBankLabel(label) {
    if (!label) return;
    try { await saveStoreData(BANK_LABEL_ID, label); } catch (e) { console.error('保存题库名称失败:', e); }
}
async function loadBankLabel() {
    try { return await getStoreData(BANK_LABEL_ID); } catch (e) { return null; }
}

// 老版本只把作答混在 convertedJson 里，第一次运行时把它们迁移进 answerMap。
// 只补 answerMap 里没有的题：快照可能比实时的 answerMap 更旧，
// 无条件覆盖会把用户刚答的新答案顶回旧答案。
async function migrateLegacyAnswers() {
    const saved = await getJsonData();
    if (!saved || typeof saved !== 'object') return 0;
    if (!answerMapCache) answerMapCache = { version: 1, answers: {} };
    const before = Object.keys(answerMapCache.answers || {}).length;
    Object.keys(saved).forEach(chapter => {
        const value = saved[chapter];
        if (!value || typeof value !== 'object') return;
        Object.keys(value).forEach(type => {
            const list = value[type];
            if (!Array.isArray(list)) return;
            list.forEach(q => {
                if (!q || !q.userAnswer) return;
                const key = answerKeyOf(chapter, q);
                if (answerMapCache.answers[key]) return; // 已有更新记录，保留
                answerMapCache.answers[key] = {
                    userAnswer: String(q.userAnswer).toUpperCase(),
                    chooseRight: q.chooseRight,
                    updatedAt: Date.now()
                };
            });
        });
    });
    const after = Object.keys(answerMapCache.answers || {}).length;
    if (after > before) await saveAnswerMapNow();
    return after - before;
}
