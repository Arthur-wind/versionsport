const { exerciseOptions, exerciseGuideMap } = require('./exercises.js')

const PREPARE_SECONDS = 5
const SET_REST_SECONDS = 20
const MOVEMENT_REST_SECONDS = 30

function clock(seconds) {
  const parts = [Math.floor(seconds / 60) % 60, seconds % 60]
  if (seconds >= 3600) parts.unshift(Math.floor(seconds / 3600))
  return parts.map(n => String(n).padStart(2, '0')).join(':')
}

function buildRoutine(items) {
  const invalid = '计划中的动作或时长无效，请返回检查。'
  if (!Array.isArray(items) || !items.length) throw new Error(invalid)
  const groups = []
  let active = 0
  let total = PREPARE_SECONDS
  const movements = items.map((item, index) => {
    const exercise = exerciseOptions.find(option => item && option.id === item.exercise_type)
    if (!exercise || !Array.isArray(item.sets) || !item.sets.length) throw new Error(invalid)
    const times = item.sets.map((set, setIndex) => {
      const seconds = set && set.duration_seconds
      if (!Number.isInteger(seconds) || seconds < 1 || seconds > 43200) throw new Error(invalid)
      const previous = groups[groups.length - 1]
      const rest = !previous ? 0 : previous.id === exercise.id ? SET_REST_SECONDS : MOVEMENT_REST_SECONDS
      groups.push({
        ...exercise, focus: exerciseGuideMap[exercise.id].focus,
        movement: index + 1, number: setIndex + 1, count: item.sets.length,
        seconds, rest, activeBefore: active
      })
      active += seconds
      total += seconds + rest
      return clock(seconds)
    })
    return {
      ...exercise, order: index + 1, count: times.length,
      timing: times.every(time => time === times[0]) ? '每组 ' + times[0] : times.join(' / ')
    }
  })
  return {
    groups, movements, active, total,
    signature: JSON.stringify(groups.map(group => [group.id, group.movement, group.seconds]))
  }
}

function initialState() {
  return { phase: 'ready', index: 0, remaining: 0, tickAt: null }
}

// index 在准备与休息时指向即将训练的组。tickAt 为 null 时不走表。
function advance(routine, state, action, now) {
  const { groups } = routine
  const { phase, index, remaining, tickAt } = state
  const timed = (phase, index, seconds) => ({ phase, index, remaining: seconds * 1000, tickAt: now })
  if (phase === 'ready') return action === 'start' ? timed('prepare', 0, PREPARE_SECONDS) : state
  if (phase === 'review') return state
  if (tickAt === null) return action === 'resume' ? { ...state, tickAt: now } : state
  if (action === 'skipRest' && phase === 'rest') return timed('work', index, groups[index].seconds)
  if (action !== 'tick' && action !== 'pause') return state

  // 用实际间隔抵消定时器延迟。时钟跳变或长时间卡顿时暂停，避免后台补计。
  const elapsed = now - tickAt
  if (elapsed < 0 || elapsed > 5000) return { ...state, tickAt: null }
  let next
  if (remaining > elapsed) {
    next = { ...state, remaining: remaining - elapsed, tickAt: now }
  } else if (phase !== 'work') {
    // 每次最多进入下一阶段，不把用户未看到的时间抵扣到下一组。
    next = timed('work', index, groups[index].seconds)
  } else if (index + 1 < groups.length) {
    next = timed('rest', index + 1, groups[index + 1].rest)
  } else {
    return { phase: 'review', index: groups.length, remaining: 0, tickAt: null }
  }
  return action === 'pause' ? { ...next, tickAt: null } : next
}

function timerView(routine, state) {
  const { phase, index, remaining, tickAt } = state
  const current = routine.groups[index]
  const next = routine.groups[index + 1]
  const left = Math.ceil(remaining / 1000)
  const done = current ? current.activeBefore + (phase === 'work' ? current.seconds - left : 0) : routine.active
  let label = '本组剩余'
  if (phase === 'prepare') label = '准备开始'
  if (phase === 'rest') label = current.rest === SET_REST_SECONDS ? '组间休息' : '换动作休息'
  let preview = '最后一组，结束后确认打卡'
  if (phase !== 'work' && current) preview = '接下来练 ' + clock(current.seconds)
  else if (next) preview = '休息 ' + next.rest + ' 秒后 · ' + next.name + ' 第 ' + next.number + ' 组'
  return {
    phase, paused: tickAt === null && phase !== 'ready' && phase !== 'review',
    current: current || null, label, preview, timer: clock(left),
    progress: Math.floor(100 * done / routine.active), activeTime: clock(done), completed: index
  }
}

module.exports = { buildRoutine, clock, initialState, advance, timerView }
