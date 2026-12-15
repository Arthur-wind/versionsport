"""Chinese exercise references and direct answers for the mini-program coach."""

import re

COACH_DEFAULT_SUGGESTIONS = [
    "深蹲怎么做才标准？",
    "做俯卧撑时屁股老是塌下去怎么办？",
    "平板支撑为什么会腰酸？",
    "新手一周练几次比较合适？",
]


COACH_KNOWLEDGE_BASE = [
    {
        "id": "general_training",
        "title": "通用训练原则",
        "keywords": ["训练", "新手", "计划", "恢复", "动作"],
        "summary": "优先保证动作安全和技术规范，再逐步提升强度。",
        "steps": [
            "训练前热身 5-10 分钟，活动关节并让身体微微出汗。",
            "稳定动作质量后再增加训练量或负重。",
            "同一肌群的高强度训练之间至少间隔 24-48 小时用于恢复。",
        ],
        "mistakes": [
            "一开始就上超出控制范围的负重。",
            "全程屏住呼吸，动作节奏紊乱。",
            "忽视身体的疼痛信号，强行增加训练量。",
        ],
        "breathing": "发力阶段呼气，还原阶段吸气。",
        "progression": "新手每周 3 次训练即可，待动作可稳定复现后再增加难度。",
        "suggested_questions": [
            "新手一周练几次比较好？",
            "力量训练前怎么热身？",
            "怎么在不加重的情况下提高训练质量？",
        ],
    },
    {
        "id": "squat",
        "title": "深蹲指导",
        "keywords": ["深蹲", "膝盖", "髋", "下蹲深度", "脚跟"],
        "summary": "先屈髋后坐，保持躯干稳定，膝盖沿脚尖方向运动。",
        "steps": [
            "双脚与肩同宽站好，收紧核心。",
            "臀部向后坐同时屈膝下蹲，保持背部挺直。",
            "全脚掌发力蹬地站起，重心放在脚掌中部。",
        ],
        "mistakes": ["膝盖内扣", "脚跟离地", "上半身前倾过度"],
        "breathing": "下蹲时吸气，站起时呼气。",
        "progression": "自重深蹲熟练后再尝试加停顿或负重。",
        "suggested_questions": [
            "深蹲时膝盖为什么总往内扣？",
            "深蹲要蹲多深才算到位？",
            "标准深蹲应该哪里发力？",
        ],
    },
    {
        "id": "pushup",
        "title": "俯卧撑指导",
        "keywords": ["俯卧撑", "手肘", "核心", "塌腰"],
        "summary": "身体保持一条直线，有控制地下降，发力推起时躯干不松散。",
        "steps": [
            "双手放在肩部正下方或略宽于肩。",
            "收紧核心和臀部，从头到脚保持一条直线。",
            "身体降到胸部接近地面，然后平稳推起。",
        ],
        "mistakes": ["腰部塌陷", "手肘张得太开", "动作幅度不够"],
        "breathing": "下降时吸气，推起时呼气。",
        "progression": "如果标准俯卧撑做不了，先从跪姿或撑墙俯卧撑开始。",
        "suggested_questions": [
            "做俯卧撑怎么不让腰塌下去？",
            "俯卧撑手放多宽最好？",
            "怎么从跪姿进阶到标准俯卧撑？",
        ],
    },
    {
        "id": "plank",
        "title": "平板支撑指导",
        "keywords": ["平板支撑", "核心", "腰酸", "收紧"],
        "summary": "从头到脚拉成一条直线，肋骨、骨盆、臀部都要保持稳定。",
        "steps": [
            "手肘放在肩膀正下方，脚跟向后延伸。",
            "收紧腹部并轻微收骨盆，不要让腰塌陷。",
            "颈部保持中立，自然呼吸不要憋气。",
        ],
        "mistakes": ["腰部下塌", "臀抬得过高", "呼吸急促或憋气"],
        "breathing": "尽量保持鼻呼吸，避免长时间憋气。",
        "progression": "短时间高质量的支撑比长时间塌腰支撑效果好得多。",
        "suggested_questions": [
            "平板支撑腰酸是怎么回事？",
            "新手平板支撑撑多久合适？",
            "平板支撑应该哪里发力？",
        ],
    },
    {
        "id": "lunge", "title": "弓步蹲指导", "keywords": ["弓步蹲", "弓箭步", "弓步", "箭步蹲"],
        "summary": "先站稳再下蹲，前膝和脚尖朝同一个方向。",
        "steps": ["双脚前后分开，左右也留一点距离，像站在两条平行线上。",
                  "保持躯干稳定，屈膝垂直下沉。", "前脚踩稳地面，慢慢站起，再换边练习。"],
        "mistakes": ["前膝内扣", "两脚踩在一条线上", "身体向前扑"],
        "breathing": "下蹲时吸气，站起时呼气。",
        "progression": "如果容易晃，可以先扶着稳固的支撑物，缩小下蹲幅度。",
        "suggested_questions": ["弓步蹲站不稳怎么办？", "弓步蹲怎么呼吸？"],
    },
    {
        "id": "jumping_jack", "title": "开合跳指导", "keywords": ["开合跳", "开合步"],
        "summary": "先把手脚开合的节奏配合好，再逐渐提速。",
        "steps": ["双脚并拢站好，手臂自然垂在身体两侧。", "双脚分开时同步抬起双臂，膝盖微屈，轻轻落地。",
                  "双脚合拢时放下手臂，保持落地声音轻而均匀。"],
        "mistakes": ["落地时膝盖僵直", "手脚不同步"],
        "breathing": "保持自然呼吸，可以在打开时吸气，合拢时呼气，不必刻意憋气。",
        "progression": "想减少跳跃或避免打扰楼下，可以改成左右交替迈步的开合步。",
        "suggested_questions": ["不想跳跃怎么做开合跳？", "开合跳怎么呼吸？"],
    },
    {
        "id": "shoulder_press", "title": "肩上推举指导", "keywords": ["肩上推举", "推肩", "肩推", "推举"],
        "summary": "上推时保持躯干稳定，手腕尽量与前臂对齐。",
        "steps": ["双手放在肩旁，手肘略靠前。", "收紧腹部，双手平稳向上推到舒适的高度。",
                  "慢慢回落到起始位置，保持左右同步。"],
        "mistakes": ["腰部过度后仰", "借惯性上推", "手腕向后折"],
        "breathing": "向上推举时呼气，缓慢回落时吸气。",
        "progression": "先用空手练习推举路线，能稳定控制后再考虑小重量。",
        "suggested_questions": ["肩上推举时怎么避免后仰？", "推肩怎么呼吸？"],
    },
    {
        "id": "bicep_curl", "title": "二头弯举指导", "keywords": ["二头弯举", "弯举", "肱二头肌", "二头肌"],
        "summary": "固定上臂，只让前臂绕肘关节移动。",
        "steps": ["站稳后让手肘自然靠近身体两侧。", "保持手腕平直，弯曲手肘，缓慢抬起前臂。",
                  "有控制地放下，避免靠身体前后摆动借力。"],
        "mistakes": ["上臂前后摆动", "靠甩动提起重量", "下放过快"],
        "breathing": "弯起前臂时呼气，缓慢放下时吸气。",
        "progression": "先把下放速度放慢，能保持身体稳定后再考虑增加重量。",
        "suggested_questions": ["二头弯举时手肘乱动怎么办？", "弯举怎么呼吸？"],
    },
]


_ALIASES = {
    "squat": ("深蹲", "下蹲", "蹲起", "squat"),
    "pushup": ("俯卧撑", "俯卧挺身", "伏地挺身", "pushup"),
    "plank": ("平板支撑", "平板撑", "plank"),
    "lunge": ("弓步", "弓箭步", "箭步蹲", "lunge"),
    "jumping_jack": ("开合跳", "开合步", "jumpingjack"),
    "shoulder_press": ("肩推", "推肩", "推举", "shoulderpress"),
    "bicep_curl": ("弯举", "二头肌", "bicepcurl"),
}
_DOCS = {doc["id"]: doc for doc in COACH_KNOWLEDGE_BASE}


def _named_actions(question):
    text = re.sub(r"[-_\s]", "", question.lower())
    return [key for key, names in _ALIASES.items() if any(name in text for name in names)]


def references(question, history):
    """Explicit action names win over shared keywords such as 核心 and 手肘."""
    actions = _named_actions(question)
    if not actions and re.search(r"呼吸|吸气|呼气|发力|姿势|几组|几次|多久|塌腰|内扣|进阶|简单点|那个|这个|刚才|上一个|^那", question):
        for message in reversed(history):
            if message["role"] == "user":
                actions = _named_actions(message["content"])
                if actions:
                    break
    if actions:
        return [_DOCS[key] for key in actions[:3]]
    if re.search(r"膝盖内扣|脚跟离地|蹲多深", question):
        return [_DOCS["squat"]]
    if re.search(r"热身|训练|新手|恢复|健身|运动|计划|进阶|呼吸", question):
        return [_DOCS["general_training"]]
    return []


def chinese_answer(value):
    """Discard empty, malformed or untranslated model output, including reasoning blocks."""
    if not isinstance(value, str):
        return ""
    text = re.sub(r"<think>.*?</think>", "", value, flags=re.I | re.S)
    text = text.replace("\\n", "\n").strip().replace("**", "")
    if not text or re.search(r"<(?:/?think|\|)|[\u3040-\u30ff\uac00-\ud7af]", text, re.I):
        return ""
    # A Chinese salutation followed by an English paragraph is also invalid.
    han = len(re.findall(r"[\u3400-\u9fff]", text))
    if han < 2 or len(re.findall("[a-zA-Z]", text)) > max(6, han):
        return ""
    if re.search(r"(?:[a-zA-Z]{2,}[\s,]+){3}[a-zA-Z]+", text):
        return ""
    return text


def direct_answer(question, docs):
    """Short, reviewed answers to common questions. Let the model handle open questions."""
    q = re.sub(r"\s", "", question).lower()
    if re.fullmatch(r"(你好呀?|您好|嗨|哈[喽啰罗]|在吗|hello|hi|早上好|晚上好|你是谁|你能做什么)[啊呀吗!！。？?~～]*", q):
        return "你好，我是你的运动教练。你可以问我动作怎么做，也可以告诉我今天能练多久、手边有什么器械，我帮你安排训练。"
    if re.fullmatch(r"(谢谢|多谢|感谢|好的|明白了|知道了)[你啦啊呀!！。~～]*", q):
        return "不客气！练习时如果有哪个步骤拿不准，随时问我。"
    if re.search("疼|刺痛|胸闷|头晕|受伤|关节痛|腰痛|膝.*痛", q):
        return "先停下引起不适的动作，不要硬撑。仅凭聊天无法判断原因。如果不适明显或持续，请及时就医。"
    if re.search("没有哑铃|没哑铃|代替哑铃|替代哑铃|哑铃.*替代", q):
        return "想练手臂的话，可以先空手练习弯举，或者用两瓶大小相同、能握稳的塑料水瓶。拧紧瓶盖，先少装一点水，保持手肘靠近身体，慢慢抬起再放下。"
    if re.search(r"(一周|每周|周练).{0,6}(几|多少)(次|天|回)", q):
        return "刚开始可以每周安排 2～3 次训练，例如周一和周四各练一次。两次之间留出恢复时间，动作能稳定完成后再考虑加一次。"
    if re.search(r"热身|暖身", q) and not re.search("热身后|热身完", q):
        return "先原地慢走，让身体逐渐热起来，再轻轻活动肩、髋、膝和脚踝。最后用较小幅度慢做几次今天要练的动作。整个热身可以安排 5～10 分钟。"
    if len(docs) != 1:
        return ""
    doc = docs[0]
    key = doc["id"]
    if re.search("呼吸|吸气|呼气|憋气", q):
        return doc["title"].removesuffix("指导") + "的呼吸节奏可以这样配合：\n" + doc["breathing"]
    if key == "general_training":
        return ""
    if key == "squat":
        if re.search("内扣|往里|膝盖", q):
            return "先把深蹲幅度减小，保持脚跟、大脚趾根和小脚趾根都踩实。下蹲和站起时，让膝盖顺着脚尖方向移动。可以正对镜子慢做几次，观察两侧是否同步。"
        if re.search("多深|幅度|脚跟", q):
            return "蹲到脚跟能踩稳、背部能保持稳定的位置就可以。脚跟一旦抬起或身体明显前倾，就先减小幅度，慢慢练稳再加深。"
    if key == "pushup" and re.search("塌|腰|屁股|臀|做不了|做不起", q):
        return "先改成靠墙俯卧撑。双手撑墙，收紧腹部和臀部，让肩、髋和脚踝保持一条直线。屈肘时让胸口和髋部一起靠近墙，推起时也一起离开。能稳住后再降低支撑高度。"
    if key == "plank" and re.search("腰|多久|多长|秒|分钟", q):
        return "先缩短每次支撑的时间。手肘放在肩膀正下方，轻收腹部和臀部，保持自然呼吸。一旦腰部开始下沉或出现不适，就放下膝盖休息，不必为了计时硬撑。"
    if key == "jumping_jack" and re.search("楼下|不跳|不想跳|安静|噪音|落地", q):
        return doc["progression"] + "向侧面迈出一只脚时双臂上举，收脚时放下双臂，再换另一侧。"
    if re.search("进阶|简单点|站不稳|晃|做不了|太难", q):
        return doc["progression"]
    if re.search("错误|常见问题|注意什么|注意事项|要注意", q):
        return doc["summary"] + "\n\n容易出错的地方有" + "、".join(doc["mistakes"]) + "。"
    if re.search("怎么做|如何做|如何正确做|怎么练|标准动作|动作要领|正确姿势|教学|动作要点|才标准", q) or q.rstrip("？！?。") in _ALIASES[key]:
        return "\n".join(f"{n}. {step}" for n, step in enumerate(doc["steps"], 1)) + "\n\n" + doc["breathing"]
    return ""


def fallback(question, docs):
    if docs and docs[0]["id"] != "general_training":
        return "\n\n".join(doc["title"] + "\n" + doc["summary"] + doc["breathing"] for doc in docs)
    if re.search("计划|在家|健身|新手|怎么练|训练|运动", question):
        return "先从你能稳定完成的动作开始，例如热身后练徒手深蹲和靠墙俯卧撑，组间休息到呼吸平稳。你今天能练多久，想重点练哪个部位？"
    return "我还没弄清你想练什么。可以告诉我动作名称和遇到的困难吗？比如「俯卧撑时腰会塌，怎么调整？」"
