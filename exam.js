// 模拟考试：按章节范围随机抽题 → 作答 → 交卷评分
// 依赖 index.js 里的全局工具：shuffleArray / buildOptionView / recordAttempt / escapeHtml / currentData

const EXAM_QUESTION_COUNT = 50
const EXAM_RECORD_ID = 'examRecord'
// 考试限时 45 分钟，时间到自动交卷
const EXAM_DURATION_MS = 45 * 60 * 1000
// 剩余时间少于这个值时倒计时变红提醒
const EXAM_WARN_MS = 5 * 60 * 1000

let examState = null
let examTickTimer = null
let examLastRecord = null

// ---------- 小工具 ----------

function examPad2(n) {
    return String(n).padStart(2, '0')
}

function examFormatDuration(ms) {
    const total = Math.max(0, Math.floor(ms / 1000))
    const h = Math.floor(total / 3600)
    const m = Math.floor((total % 3600) / 60)
    const s = total % 60
    if (h > 0) return `${h}:${examPad2(m)}:${examPad2(s)}`
    return `${examPad2(m)}:${examPad2(s)}`
}

function examFormatDate(ts) {
    if (!ts) return ''
    const d = new Date(ts)
    return `${d.getFullYear()}-${examPad2(d.getMonth() + 1)}-${examPad2(d.getDate())} ${examPad2(d.getHours())}:${examPad2(d.getMinutes())}`
}

// 题干自带「1.」「12、」这类编号，考试里重新编号，显示前去掉
function examStripNumber(text) {
    return String(text == null ? '' : text).replace(/^\s*\d+\s*[.、．)）]\s*/, '').trim()
}

function examAnswerCanonical(question) {
    const select = (question && question.select) || {}
    return String((question && question.answer) || '')
        .toUpperCase()
        .split('')
        .filter(ch => Object.prototype.hasOwnProperty.call(select, ch))
        .sort()
        .join('')
}

// 只有选项齐全、答案可用的题才能进试卷
function examQuestionUsable(question) {
    if (!question || !question.select || typeof question.select !== 'object') return false
    const keys = Object.keys(question.select).filter(key => String(question.select[key] == null ? '' : question.select[key]).trim() !== '')
    if (keys.length < 2) return false
    return examAnswerCanonical(question).length > 0
}

function examChapterQuestions(data, chapter) {
    const value = (data && data[chapter]) || {}
    const list = []
    Object.keys(value).forEach(type => {
        const arr = value[type]
        if (!Array.isArray(arr)) return
        arr.forEach((question, index) => {
            if (examQuestionUsable(question)) list.push({ chapter, type, index, question })
        })
    })
    return list
}

function examChapterList(data) {
    return Object.keys(data || {}).filter(chapter => examChapterQuestions(data, chapter).length > 0)
}

// ---------- 试卷生成 ----------

function examBuildPaper(pool, count) {
    return shuffleArray(pool).slice(0, count).map(item => ({
        chapter: item.chapter,
        type: item.type,
        index: item.index,
        question: item.question,
        chosen: []
    }))
}

function examStartPaper(pool, count, meta) {
    const paper = examBuildPaper(pool, count)
    if (!paper.length) {
        window.alert('当前范围内没有可用的题目，换一个范围试试。')
        return
    }
    examState = {
        mode: 'answering',
        paper,
        current: 0,
        startedAt: Date.now(),
        deadline: Date.now() + EXAM_DURATION_MS,
        timedOut: false,
        range: meta ? meta.range : '',
        count
    }
    renderExamPanel()
    examStartTimer()
}

// 剩余毫秒数（负数表示已超时）
function examRemainMs() {
    if (!examState || !examState.deadline) return EXAM_DURATION_MS
    return examState.deadline - Date.now()
}

function examTickLabel() {
    const remain = examRemainMs()
    const remainText = examFormatDuration(Math.max(0, remain))
    const usedText = examFormatDuration(Date.now() - examState.startedAt)
    return { remain, remainText, usedText, warn: remain <= EXAM_WARN_MS }
}

function examStartTimer() {
    examStopTimer()
    examTickTimer = setInterval(() => {
        if (!examState || examState.mode !== 'answering') return
        const node = document.getElementById('examTimer')
        const used = document.getElementById('examUsed')
        const tick = examTickLabel()
        if (node) {
            node.textContent = tick.remainText
            node.classList.toggle('exam-timer-warn', tick.warn)
        }
        if (used) used.textContent = tick.usedText
        // 到点自动交卷：不再等用户点按钮
        if (tick.remain <= 0) {
            examStopTimer()
            examState.timedOut = true
            examSubmitPaper({ auto: true })
        }
    }, 1000)
}

function examStopTimer() {
    if (examTickTimer) {
        clearInterval(examTickTimer)
        examTickTimer = null
    }
}

// ---------- 面板渲染 ----------

function examOverlay() {
    return document.getElementById('examOverlay')
}

function openExamPanel() {
    const overlay = examOverlay()
    if (!overlay) return
    if (!currentData || !Object.keys(currentData).length) {
        window.alert('还没有题库，先在页面顶部选择一个题库再开始模拟考试。')
        return
    }
    overlay.hidden = false
    examState = { mode: 'settings' }
    examLoadRecord().then(() => { if (examState && examState.mode === 'settings') renderExamPanel() })
    renderExamPanel()
}

function closeExamPanel() {
    if (examState && examState.mode === 'answering') {
        if (!window.confirm('考试还没交卷，确定放弃本次考试吗？交卷后才有成绩。')) return
    }
    examStopTimer()
    examState = null
    const overlay = examOverlay()
    if (overlay) overlay.hidden = true
}

function renderExamPanel() {
    const body = document.getElementById('examBody')
    const footer = document.getElementById('examFooter')
    const title = document.getElementById('examTitle')
    if (!body || !footer || !examState) return

    if (examState.mode === 'settings') {
        if (title) title.textContent = '模拟考试'
        body.innerHTML = examSettingsHtml()
        footer.innerHTML = `<span class="exam-note">限时 45 分钟，到点自动交卷；交卷后自动评分，答过的题会记入错题统计。</span>`
        examBindSettings()
        return
    }
    if (examState.mode === 'answering') {
        if (title) title.textContent = '模拟考试进行中'
        body.innerHTML = examAnsweringHtml()
        footer.innerHTML = examActionsHtml()
        examBindAnswering()
        return
    }
    if (examState.mode === 'result') {
        if (title) title.textContent = '模拟考试成绩'
        body.innerHTML = examResultHtml()
        footer.innerHTML = examResultActionsHtml()
        examBindResult()
    }
}

function examSettingsHtml() {
    const chapters = examChapterList(currentData)
    if (!chapters.length) {
        return `<div class="exam-empty">当前题库没有可用的题目（每题至少要有 2 个选项且答案非空）。</div>`
    }
    const options = chapters.map((chapter, idx) => {
        const total = examChapterQuestions(currentData, chapter).length
        return `<option value="${escapeHtml(chapter)}">${escapeHtml(chapter)}（${total} 题）</option>`
    }).join('')
    // 起点默认第一章、终点默认最后一章（原来两处共用同一份 selected，导致起点也落在最后一章）
    const startOptions = chapters.map((chapter, idx) => {
        const total = examChapterQuestions(currentData, chapter).length
        return `<option value="${escapeHtml(chapter)}"${idx === 0 ? ' selected' : ''}>${escapeHtml(chapter)}（${total} 题）</option>`
    }).join('')
    const endOptions = chapters.map((chapter, idx) => {
        const total = examChapterQuestions(currentData, chapter).length
        return `<option value="${escapeHtml(chapter)}"${idx === chapters.length - 1 ? ' selected' : ''}>${escapeHtml(chapter)}（${total} 题）</option>`
    }).join('')
    const total = chapters.reduce((sum, chapter) => sum + examChapterQuestions(currentData, chapter).length, 0)
    const last = examLastRecord
        ? `<div class="exam-last">上次模拟考：<b>${examLastRecord.score} 分</b> · ${examLastRecord.correct}/${examLastRecord.total} 题正确 · ${examFormatDate(examLastRecord.at)}</div>`
        : ''
    return `
        <div class="exam-intro">
            <p>从当前题库里按章节范围<b>随机抽取 ${EXAM_QUESTION_COUNT} 道题</b>，限时 <b>45 分钟</b>，全部作答后交卷自动评分；时间到会强制交卷。</p>
            <div class="exam-range">
                <label>考试范围
                    <select id="examStartChapter">${startOptions}</select>
                    <span>到</span>
                    <select id="examEndChapter">${endOptions}</select>
                </label>
            </div>
            <p class="exam-count" id="examCountTip"></p>
            ${last}
        </div>
        <div class="exam-actions">
            <button type="button" class="exam-primary" id="examStartBtn">开始考试</button>
        </div>`
}

function examRangeChapters() {
    const start = document.getElementById('examStartChapter')
    const end = document.getElementById('examEndChapter')
    const chapters = examChapterList(currentData)
    if (!start || !end || !chapters.length) return []
    let from = chapters.indexOf(start.value)
    let to = chapters.indexOf(end.value)
    if (from === -1) from = 0
    if (to === -1) to = chapters.length - 1
    if (from > to) { const tmp = from; from = to; to = tmp }
    return chapters.slice(from, to + 1)
}

function examUpdateCountTip() {
    const tip = document.getElementById('examCountTip')
    if (!tip) return
    const chapters = examRangeChapters()
    const total = chapters.reduce((sum, chapter) => sum + examChapterQuestions(currentData, chapter).length, 0)
    const real = Math.min(EXAM_QUESTION_COUNT, total)
    if (total) {
        tip.innerHTML = total < EXAM_QUESTION_COUNT
            ? `该范围共 <b>${total}</b> 道可用题，不足 ${EXAM_QUESTION_COUNT} 道，本次将考全部 <b>${real}</b> 道`
            : `该范围共 <b>${total}</b> 道可用题，随机抽 <b>${EXAM_QUESTION_COUNT}</b> 道`
    } else {
        tip.textContent = '该范围没有可用题目。'
    }
    const btn = document.getElementById('examStartBtn')
    if (btn) btn.disabled = total === 0
}

function examBindSettings() {
    const start = document.getElementById('examStartChapter')
    const end = document.getElementById('examEndChapter')
    const btn = document.getElementById('examStartBtn')
    if (start) start.addEventListener('change', examUpdateCountTip)
    if (end) end.addEventListener('change', examUpdateCountTip)
    examUpdateCountTip()
    if (btn) {
        btn.addEventListener('click', () => {
            const chapters = examRangeChapters()
            const pool = []
            chapters.forEach(chapter => examChapterQuestions(currentData, chapter).forEach(item => pool.push(item)))
            if (!pool.length) return
            const range = chapters.length === 1 ? chapters[0] : `${chapters[0]} ~ ${chapters[chapters.length - 1]}`
            examStartPaper(pool, Math.min(EXAM_QUESTION_COUNT, pool.length), { range })
        })
    }
}

function examAnsweringHtml() {
    const paper = examState.paper
    const item = paper[examState.current]
    const answered = paper.filter(row => row.chosen.length > 0).length
    const nav = paper.map((row, idx) => {
        const cls = ['exam-nav-item']
        if (row.chosen.length) cls.push('answered')
        if (idx === examState.current) cls.push('current')
        return `<button type="button" class="${cls.join(' ')}" data-exam-nav="${idx}">${idx + 1}</button>`
    }).join('')

    // 选项沿用「选项乱序」开关：显示字母重新编 A/B/C/D，作答仍映射回题库原答案
    const view = buildOptionView(item.question, item.chapter, item.type)
    const options = view.displayKeys.map(displayKey => {
        const originalKey = view.displayToOriginal[displayKey]
        const text = String(item.question.select[originalKey] == null ? '' : item.question.select[originalKey]).trim()
        const checked = item.chosen.indexOf(originalKey) !== -1
        return `<label class="exam-option${checked ? ' active' : ''}" data-exam-option="${escapeHtml(originalKey)}">
            <input type="checkbox" ${checked ? 'checked' : ''}>
            <span>${displayKey}. ${escapeHtml(text)}</span>
        </label>`
    }).join('')

    const tick = examTickLabel()
    return `
        <div class="exam-progress">
            <span>已答 <b>${answered}</b> / ${paper.length}</span>
            <span>剩余 <b id="examTimer" class="${tick.warn ? 'exam-timer-warn' : ''}">${tick.remainText}</b></span>
            <span>已用 <b id="examUsed">${tick.usedText}</b></span>
            <span class="exam-progress-range">范围：${escapeHtml(examState.range || '全部章节')}</span>
        </div>
        <div class="exam-nav">${nav}</div>
        <div class="exam-question">
            <p class="exam-q-meta">第 ${examState.current + 1} 题 · ${escapeHtml(item.chapter)}</p>
            <div class="exam-q-text">${escapeHtml(examStripNumber(item.question.question))}</div>
            <div class="exam-options">${options}</div>
        </div>`
}

function examActionsHtml() {
    const isFirst = examState.current === 0
    const isLast = examState.current === examState.paper.length - 1
    return `
        <button type="button" class="exam-ghost" id="examPrev" ${isFirst ? 'disabled' : ''}>上一题</button>
        <button type="button" class="exam-ghost" id="examNext" ${isLast ? 'disabled' : ''}>下一题</button>
        <button type="button" class="exam-primary" id="examSubmit">交卷并评分</button>
        <button type="button" class="exam-ghost" id="examQuit">放弃考试</button>`
}

function examBindAnswering() {
    const prev = document.getElementById('examPrev')
    const next = document.getElementById('examNext')
    const submit = document.getElementById('examSubmit')
    const quit = document.getElementById('examQuit')
    if (prev) prev.addEventListener('click', () => examGoto(examState.current - 1))
    if (next) next.addEventListener('click', () => examGoto(examState.current + 1))
    if (submit) submit.addEventListener('click', () => examSubmitPaper())
    if (quit) quit.addEventListener('click', closeExamPanel)
}

function examGoto(index) {
    if (!examState || examState.mode !== 'answering') return
    if (index < 0 || index >= examState.paper.length) return
    examState.current = index
    renderExamPanel()
}

// 题号/选项点击统一在 examBody 上做事件委托（只绑一次，渲染换内容不影响）
function examHandleBodyClick(event) {
    if (!examState || examState.mode !== 'answering') return
    const nav = event.target.closest('[data-exam-nav]')
    if (nav) {
        examGoto(parseInt(nav.getAttribute('data-exam-nav'), 10))
        return
    }
    const option = event.target.closest('[data-exam-option]')
    if (option) {
        // label 包着 input，点击会触发浏览器默认的勾选切换；这里统一由 state 驱动，
        // 必须阻止默认行为，否则「取消勾选」会被默认行为再加回去。
        event.preventDefault()
        const originalKey = option.getAttribute('data-exam-option')
        const item = examState.paper[examState.current]
        const pos = item.chosen.indexOf(originalKey)
        if (pos === -1) item.chosen.push(originalKey)
        else item.chosen.splice(pos, 1)
        renderExamPanel()
    }
}

// ---------- 交卷评分 ----------

function examSubmitPaper(options) {
    if (!examState || examState.mode !== 'answering') return
    const auto = !!(options && options.auto)
    const paper = examState.paper
    const unanswered = paper.filter(item => !item.chosen.length).length
    if (!auto) {
        if (unanswered > 0) {
            if (!window.confirm(`还有 ${unanswered} 道题没答，确定要交卷吗？未答的题按错误计算。`)) return
        } else if (!window.confirm('确定交卷并评分吗？')) {
            return
        }
    }

    examStopTimer()
    const durationMs = Math.min(Date.now() - examState.startedAt, EXAM_DURATION_MS)
    const rows = paper.map(item => {
        const canonical = item.chosen.slice().sort().join('')
        const correctCanonical = examAnswerCanonical(item.question)
        return {
            chapter: item.chapter,
            type: item.type,
            question: item.question,
            chosen: canonical,
            correctCanonical,
            isCorrect: canonical === correctCanonical,
            answered: canonical.length > 0
        }
    })
    const correct = rows.filter(row => row.isCorrect).length
    const score = rows.length ? Math.round(correct / rows.length * 100) : 0

    // 计入错题统计（和平时做题共用一套），交卷后一次性写入
    rows.forEach(row => {
        recordAttempt(row.chapter, row.type, row.question, row.chosen, row.isCorrect).catch(err => {
            console.error('记录模拟考作答失败:', err)
        })
    })

    examState.mode = 'result'
    examState.result = {
        rows,
        correct,
        // 未答的题单独算「未答」，不再重复计进「答错」，否则三项加起来会超过总题数
        wrong: rows.filter(row => !row.isCorrect && row.answered).length,
        unanswered,
        total: rows.length,
        score,
        durationMs,
        at: Date.now(),
        timedOut: !!examState.timedOut,
        range: examState.range,
        pool: paper.map(item => ({ chapter: item.chapter, type: item.type, index: item.index }))
    }
    saveExamRecord(examState.result)
    renderExamPanel()
}

async function saveExamRecord(result) {
    const record = {
        at: result.at,
        score: result.score,
        correct: result.correct,
        wrong: result.wrong,
        unanswered: result.unanswered,
        total: result.total,
        durationMs: result.durationMs,
        timedOut: !!result.timedOut,
        range: result.range
    }
    examLastRecord = record
    try {
        await saveStoreData(EXAM_RECORD_ID, record)
    } catch (err) {
        console.error('保存模拟考成绩失败:', err)
    }
}

async function examLoadRecord() {
    try {
        examLastRecord = await getStoreData(EXAM_RECORD_ID)
    } catch (err) {
        examLastRecord = null
    }
    return examLastRecord
}

function examResultHtml() {
    const result = examState.result
    const chapterMap = {}
    result.rows.forEach(row => {
        if (!chapterMap[row.chapter]) chapterMap[row.chapter] = { total: 0, correct: 0 }
        chapterMap[row.chapter].total += 1
        if (row.isCorrect) chapterMap[row.chapter].correct += 1
    })
    const chapterRows = Object.keys(chapterMap).map(chapter => {
        const row = chapterMap[chapter]
        const rate = Math.round(row.correct / row.total * 100)
        return `<tr><td>${escapeHtml(chapter)}</td><td class="num">${row.correct}/${row.total}</td><td class="num">${rate}%</td></tr>`
    }).join('')

    const wrongRows = result.rows.filter(row => !row.isCorrect && row.answered)
    const reviewHtml = result.rows.map((row, idx) => {
        const your = row.answered ? row.chosen : '未答'
        const explain = getQuestionExplain(row.chapter, row.question)
        return `<li class="exam-wrong-item exam-review-item">
            <p class="exam-wrong-q">${idx + 1}. ${escapeHtml(examStripNumber(row.question.question))}</p>
            <p class="exam-wrong-meta">你的答案：<span class="${row.isCorrect ? 'right' : 'wrong'}">${escapeHtml(your)}</span>　正确答案：<span class="right">${escapeHtml(row.correctCanonical)}</span>　<span>${escapeHtml(row.chapter)}</span></p>
            <div class="explain-card"><div class="explain-head"><span class="explain-title">解析</span><span class="explain-verdict ${row.isCorrect ? 'right' : 'wrong'}">${row.isCorrect ? '回答正确' : '回答错误'}</span></div><p class="explain-body${explain ? '' : ' explain-empty'}">${escapeHtml(explain || '这道题暂时没有收录解析。')}</p></div>
        </li>`
    }).join('')

    const pass = result.score >= 60
    const timeoutTip = result.timedOut
        ? `<p class="exam-timeout-tip">⏰ 本次考试时间已到（45 分钟），系统自动交卷，未作答的题目按错误计算。</p>`
        : ''
    return `
        ${timeoutTip}
        <div class="exam-score ${pass ? 'pass' : 'fail'}">
            <span class="exam-score-num">${result.score}</span>
            <span class="exam-score-label">分 · ${pass ? '及格' : '不及格'}</span>
        </div>
        <div class="exam-result-cards">
            <div class="exam-result-card"><span class="num ok">${result.correct}</span><span class="label">答对</span></div>
            <div class="exam-result-card"><span class="num danger">${result.wrong}</span><span class="label">答错</span></div>
            <div class="exam-result-card"><span class="num">${result.unanswered}</span><span class="label">未答</span></div>
            <div class="exam-result-card"><span class="num">${result.total}</span><span class="label">总题数</span></div>
            <div class="exam-result-card"><span class="num">${examFormatDuration(result.durationMs)}</span><span class="label">用时</span></div>
        </div>
        <p class="exam-result-sub">范围：${escapeHtml(result.range || '全部章节')} · ${examFormatDate(result.at)}</p>
        <section class="exam-section">
            <h3>章节得分</h3>
            <table class="exam-table"><thead><tr><th>章节</th><th>答对/总题</th><th>正确率</th></tr></thead><tbody>${chapterRows}</tbody></table>
        </section>
        <section class="exam-section">
            <h3>逐题解析（${result.total} 题，答对 ${result.correct} 题${wrongRows.length ? `，错 ${wrongRows.length} 题` : ''}）</h3>
            <ul class="exam-wrong-list">${reviewHtml}</ul>
        </section>`
}

function examResultActionsHtml() {
    const result = examState.result
    const wrongCount = result.wrong
    return `
        <button type="button" class="exam-primary" id="examRetryAll">按同样范围再考一次</button>
        <button type="button" class="exam-ghost" id="examRetryWrong" ${wrongCount ? '' : 'disabled'}>只看错题重做</button>
        <button type="button" class="exam-ghost" id="examBackSettings">重新选择范围</button>
        <button type="button" class="exam-ghost" id="examFinish">结束</button>`
}

function examBindResult() {
    const retryAll = document.getElementById('examRetryAll')
    const retryWrong = document.getElementById('examRetryWrong')
    const back = document.getElementById('examBackSettings')
    const finish = document.getElementById('examFinish')
    if (retryAll) retryAll.addEventListener('click', () => {
        const result = examState.result
        const pool = result.pool.map(ref => {
            const question = ref.index >= 0 && currentData[ref.chapter] && currentData[ref.chapter][ref.type]
                ? currentData[ref.chapter][ref.type][ref.index]
                : null
            return question ? { chapter: ref.chapter, type: ref.type, index: ref.index, question } : null
        }).filter(item => item && examQuestionUsable(item.question))
        if (!pool.length) {
            window.alert('这批题已经不在当前题库里了，请重新选择范围。')
            return
        }
        examStartPaper(pool, Math.min(EXAM_QUESTION_COUNT, pool.length), { range: result.range })
    })
    if (retryWrong) retryWrong.addEventListener('click', () => {
        const rows = examState.result.rows.filter(row => !row.isCorrect && row.answered)
        const pool = rows.map(row => ({ chapter: row.chapter, type: row.type, index: -1, question: row.question }))
        if (!pool.length) return
        examStartPaper(pool, pool.length, { range: '本次错题' })
    })
    if (back) back.addEventListener('click', () => {
        examState = { mode: 'settings' }
        renderExamPanel()
    })
    if (finish) finish.addEventListener('click', () => {
        examState = null
        const overlay = examOverlay()
        if (overlay) overlay.hidden = true
    })
}

// ---------- 入口绑定 ----------

function bindExamUI() {
    const overlay = examOverlay()
    if (overlay) {
        overlay.addEventListener('click', event => {
            if (event.target === overlay) closeExamPanel()
        })
    }
    const body = document.getElementById('examBody')
    if (body) body.addEventListener('click', examHandleBodyClick)
    const closeBtn = document.getElementById('examClose')
    if (closeBtn) closeBtn.addEventListener('click', closeExamPanel)
    const openBtn = document.querySelector('.examButton')
    if (openBtn) openBtn.addEventListener('click', openExamPanel)
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && overlay && !overlay.hidden) closeExamPanel()
    })
}

bindExamUI()
