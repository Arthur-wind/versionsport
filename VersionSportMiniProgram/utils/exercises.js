const exerciseOptions = [
  { id: 'squat', name: '深蹲', image: '/images/exercise/squat.png' },
  { id: 'pushup', name: '俯卧撑', image: '/images/exercise/pushup.png' },
  { id: 'plank', name: '平板支撑', image: '/images/exercise/plank.png' },
  { id: 'lunge', name: '弓步蹲', image: '/images/exercise/lunge.png' },
  { id: 'jumping_jack', name: '开合跳', image: '/images/exercise/jump_jack.jpg' },
  { id: 'shoulder_press', name: '肩上推举', image: '/images/exercise/shoulder_press.jpg' },
  { id: 'bicep_curl', name: '二头弯举', image: '/images/exercise/bicep_curl.jpg' }
]

const exerciseGuideMap = {
  squat: {
    title: '深蹲标准动作',
    photoHint: '从侧面拍下蹲位置，肩、髋、膝和脚踝都要入镜',
    subtitle: '建议侧拍，观察髋膝联动和下蹲深度。',
    camera: '建议侧拍',
    framing: '全身完整入镜',
    focus: '膝盖跟脚尖方向一致',
    tips: [
      '双脚与肩同宽或略宽，脚尖可微微向外。',
      '先向后坐髋再屈膝，下蹲时保持胸口打开。',
      '起身时脚跟稳定发力，避免膝盖内扣。'
    ]
  },
  pushup: {
    title: '俯卧撑标准动作',
    photoHint: '从侧面拍屈肘下放时的姿势，手腕和脚踝都要入镜',
    subtitle: '建议侧拍，观察头肩髋踝是否保持一条直线。',
    camera: '建议侧拍',
    framing: '身体横向居中',
    focus: '核心稳定，不塌腰',
    tips: [
      '双手略宽于肩，肩膀位于手腕正上方。',
      '下放时肘部自然向后下方打开，不要过度外翻。',
      '推起时保持头肩髋踝成一直线。'
    ]
  },
  plank: {
    title: '平板支撑标准动作',
    photoHint: '从侧面拍支撑姿势，肩、肘、髋和脚踝都要入镜',
    subtitle: '建议侧拍，重点看核心和臀部是否保持稳定。',
    camera: '建议侧拍',
    framing: '头到脚完整入镜',
    focus: '收紧核心，避免塌腰',
    tips: [
      '肘部位于肩正下方，前臂平放地面。',
      '腹部和臀部同时收紧，保持身体平直。',
      '均匀呼吸，不要耸肩或把臀部抬得过高。'
    ]
  },
  lunge: {
    title: '弓步蹲标准动作',
    photoHint: '从斜侧方拍弓步下蹲时的姿势，双腿不要相互遮挡',
    subtitle: '建议斜侧拍，观察前后腿和躯干稳定性。',
    camera: '建议斜侧拍',
    framing: '双腿完整入镜',
    focus: '前膝与脚尖方向一致',
    tips: [
      '前后脚拉开站稳，步幅不要过窄。',
      '下蹲时身体垂直下降，避免明显前倾。',
      '起身时以前脚脚跟发力，保持骨盆稳定。'
    ]
  },
  jumping_jack: {
    title: '开合跳标准动作',
    photoHint: '从正面拍手脚同时打开时的姿势，双手双脚都要入镜',
    subtitle: '建议正拍，观察上下肢是否同步打开。',
    camera: '建议正拍',
    framing: '手脚打开不出框',
    focus: '上下肢同频，轻柔落地',
    tips: [
      '双脚打开和双手上举保持同步。',
      '落地时用前脚掌缓冲，避免重重砸地。',
      '保持稳定节奏，不要只顾速度。'
    ]
  },
  shoulder_press: {
    title: '肩上推举标准动作',
    photoHint: '拍手臂向上推举的姿势，从双手到髋部都要入镜',
    subtitle: '建议正拍，重点观察推举路线和核心控制。',
    camera: '建议正拍',
    framing: '上半身完整入镜',
    focus: '避免耸肩和腰部反弓',
    tips: [
      '起始时手肘略低于肩线，手腕保持中立。',
      '上推时保持核心收紧，不要借腰反弓。',
      '回落时控制节奏，让肩部持续受力。'
    ]
  },
  bicep_curl: {
    title: '二头弯举标准动作',
    photoHint: '拍屈肘弯举时的姿势，从肩部到髋部和手腕都要入镜',
    subtitle: '建议正拍，观察肘部是否稳定贴近身体。',
    camera: '建议正拍',
    framing: '上臂、前臂和髋部入镜',
    focus: '固定上臂，控制离心',
    tips: [
      '站姿收紧核心，肘部自然贴近身体。',
      '上举时以上臂稳定、前臂屈肘为主。',
      '下放时速度放慢，避免借力甩动。'
    ]
  }
}

const exerciseLabelMap = exerciseOptions.reduce((acc, item) => {
  acc[item.id] = item.name
  return acc
}, {})

const scoreLabelMap = {
  angle: '角度得分',
  amplitude: '幅度得分',
  speed: '节奏得分',
  symmetry: '对称得分',
  alignment: '对齐得分',
  leg_width: '步距得分'
}

const scoreOrder = ['angle', 'amplitude', 'speed', 'symmetry', 'alignment', 'leg_width']

module.exports = {
  exerciseOptions,
  exerciseGuideMap,
  exerciseLabelMap,
  scoreLabelMap,
  scoreOrder
}
