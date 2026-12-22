"""用肩、髋相对支撑点的实测升降补充二维角度，保留原始角度用于评分。"""
from dataclasses import dataclass
from collections import deque
import json
import math
from pathlib import Path


def load_depths():
    try:
        data = json.loads((Path(__file__).with_name("models") / "strength-v2.json").read_text('utf-8'))
        squat, pushup = data['squat'], data['pushup']
        if data['version'] == 'strength-v2' and .62 <= squat <= .95 and .30 <= pushup <= .75:
            return {'squat': squat, 'pushup': pushup}
    except (OSError, KeyError, TypeError, ValueError):
        pass
    return {}


DEPTHS = load_depths()


@dataclass(frozen=True)
class Support:
    torso: float
    height: float
    shoulder: float
    x: float
    y: float
    extension: float
    front: bool = False


def front_support(image, points):
    """正面俯卧撑。已由调用者核实鼻尖、肩、肘、腕、髋均清晰。"""
    scale = max(image.shape[:2]) if hasattr(image, 'shape') else 1
    width = abs(points[11][1] - points[12][1])
    span = abs(points[15][1] - points[16][1])
    if width < 8 or not .8*width <= span <= 3.4*width:
        return None
    nose = points[0]
    if abs(nose[1] - .5*(points[11][1]+points[12][1])) > .63*width:
        return None
    out = {}
    for s in (0, 1):
        shoulder, elbow, wrist, hip = [points[j+s] for j in (11, 13, 15, 23)]
        # 身体朝向镜头，躯干投影缩短。站立和举手不能当作俯卧撑。
        if (math.dist(shoulder[1:3], hip[1:3]) > .95*width or
                hip[2] - shoulder[2] > .80*width or nose[2] < shoulder[2] - .30*width or
                wrist[2] <= elbow[2] + .13*width):
            return None
        out[s] = Support(width/scale, (wrist[2]-shoulder[2])/scale,
                         (hip[2]-shoulder[2])/scale, wrist[1]/scale, wrist[2]/scale,
                         (wrist[2]-shoulder[2])/width, True)
    return out


def measure_support(image, points, sides, squat, *, knee_support=False):
    scale = max(image.shape[:2]) if hasattr(image, 'shape') else 1
    out = {}
    for side in sides:
        shoulder, hip, wrist, base = [points[i+side][1:3] for i in (11, 23, 15, 25 if knee_support else 27)]
        torso = math.dist(shoulder, hip) / scale
        # 相机距离随分辨率变化时仍以起势躯干为单位，避免用屈身时缩短的躯干作分母。
        height = (base[1]-hip[1] if squat else wrist[1]-shoulder[1]) / scale
        lower = math.dist(points[(25 if squat else 13)+side][1:3], base if squat else wrist)
        if knee_support:
            # 膝部随身体一起移动，不能充当固定支点。改看肩、髋相对手腕的同步下降。
            out[side] = Support(torso, height, (wrist[1]-hip[1])/scale,
                                wrist[0]/scale, wrist[1]/scale, height*scale/max(1., lower))
            continue
        out[side] = Support(torso, height, (base[1]-shoulder[1]) / scale,
                            base[0]/scale, base[1]/scale, height*scale/max(1., lower))
    return out


def consistent_heights(points):
    # 斜拍投影下两侧屈伸角可能差别很大。必须有相互印证的高度，不能直接平均矛盾姿势。
    torso = sum(math.dist(points[11+s][1:3], points[23+s][1:3]) for s in (0, 1)) / 2
    return (abs(points[11][2]-points[12][2]) < .32 * torso and
            abs(points[23][2]-points[24][2]) < .30 * torso)


class Stance:
    """不把跨步后的短暂停顿当成新的深蹲起势。斜拍时双脚本身可以有高度差。"""
    def __init__(self):
        self.recent = deque(maxlen=40)

    def stable(self, current, now):
        if self.recent and now <= self.recent[-1][0]:
            self.recent.clear()
        while self.recent and now - self.recent[0][0] > .55:
            self.recent.popleft()
        moving = any(math.hypot(old[s].x-current[s].x, old[s].y-current[s].y) >
                     .44 * max(old[s].torso, current[s].torso)
                     for _, old in self.recent for s in old.keys() & current.keys())
        self.recent.append((now, current))
        return not moving


def top_position(pose, squat):
    """允许斜拍时伸直的手臂在画面中略屈，仍须能看清身体支撑。"""
    if squat:
        if pose.primary >= 160:
            return True
        # 斜拍造成左右膝投影不同时，要求双侧髋都展开，且两腿均有实测伸展。
        return (pose.primary >= 145 and len(pose.support) == 2 and
                min(pose.angles.get("left_hip", 0), pose.angles.get("right_hip", 0)) >= 160 and
                min(pose.angles.get("left_knee", 0), pose.angles.get("right_knee", 0)) >= 125 and
                all(p.extension >= 1.80 and p.height >= p.torso for p in pose.support.values()))
    if pose.front:
        return pose.primary >= 128 and all(p.height >= .80*p.torso for p in pose.support.values())
    line = pose.angles.get("shoulder_hip_knee" if pose.knee_support else "body_line", 0)
    # 斜拍时上臂会缩短。肩腕垂距和前臂长度之比接近 2，且躯干展开才采纳。
    return (pose.primary >= 155 or
            (pose.primary >= 145 and line >= 145 and
             all(p.height > .75*p.torso for p in pose.support.values())) or
            (pose.primary >= 135 and line >= 160 and
             all(p.extension >= 1.8 and p.height >= 1.1*p.torso for p in pose.support.values())))


def displacement(reference, current):
    common = reference.keys() & current.keys()
    if not common:
        return None
    drops = []
    for s in common:
        top, now = reference[s], current[s]
        if top.front != now.front or top.torso <= 0 or not .48 <= now.torso/top.torso <= 1.45:
            return None
        drops.append(((top.height - now.height) / top.torso,
                      (top.shoulder - now.shoulder) / top.torso,
                      math.hypot(now.x-top.x, now.y-top.y) / top.torso))
    return (sum(d[0] for d in drops)/len(drops), sum(d[1] for d in drops)/len(drops),
            max(d[2] for d in drops))


def _recovered(pose, reference, peak, change, squat):
    """已经过实测转折，按同一侧支点核实是否回到了起势高度。"""
    if not peak or not peak.support or pose.primary < (150 if squat else 135):
        return False
    common = reference.keys() & peak.support.keys() & pose.support.keys()
    if not common or change[2] > .20 or pose.primary - peak.primary < 35:
        return False
    for side in common:
        start, bottom, end = reference[side], peak.support[side], pose.support[side]
        if end.extension < max(1.75, start.extension - .12):
            return False
        # 两条高度必须各自走过明确行程并恢复至少八成。不能用一侧抵消另一侧。
        for key in ("height", "shoulder"):
            travel = getattr(start, key) - getattr(bottom, key)
            residual = getattr(start, key) - getattr(end, key)
            if travel < (.40 if squat else .25)*start.torso or abs(residual) > .20*travel:
                return False
    return True


def progress(pose, reference, angular, target, squat, peak=None):
    """返回判定进度及是否同时满足两条实测位移。不会补造缺帧。"""
    top = top_position(pose, squat)
    if pose.front and not top:
        angular = max(.01, angular)
    if not reference:
        return (min(0., angular) if top else angular), False
    change = displacement(reference, pose.support)
    if change is None:
        return angular, False
    limb, body, foot = change
    if pose.knee_support:
        if top and limb < .20 and body < .20:
            return min(0., angular), False
        down = (pose.primary <= 110 and limb >= target and body >= .15 and foot <= .20)
        return max(.01, angular, min(limb/target, 1.25 if down else .9)), down
    if pose.front:
        # 脚踝被自己挡住时，须同时看到两侧屈肘、双手稳定支撑和相对肩宽的下放。
        if top and limb < .24:
            return min(0., angular), False
        down = limb >= .39 and foot < .30 and pose.primary <= 116
        return max(.01, angular, min(limb/.47, 1.25 if down else .9)), down
    depth = (limb + body) / 2
    # 相机缩放也会改变高度。另须观察到屈膝、屈肘或相对于小腿/前臂的缩短。
    shortened = any(reference[s].extension - pose.support[s].extension > .17
                    for s in reference.keys() & pose.support.keys())
    coordinated = ((shortened or pose.primary < 140) and
                   foot < .50 and limb >= (.38 if squat else .23) and
                   body >= (.45 if squat else .19))
    if top and (depth < .20 or min(limb, body) < .09):
        return min(0., angular), False
    if not top and _recovered(pose, reference, peak, change, squat):
        return 0., False
    if foot >= .50 or min(limb, body) < .09:
        return angular, False
    # 两路高度同步变化才支持新峰值。浅幅时保留滞回区，回到高位才重新起势。
    # 斜拍时膝角可能稍大。髋与肩同步下降，且小腿投影相对缩短，三者同时支持才接受。
    if (squat and coordinated and foot < .20 and pose.primary <= 115 and
            limb >= .45 and body >= .75 and
            all(reference[s].extension - pose.support[s].extension >= .35
                for s in reference.keys() & pose.support.keys())):
        return max(1., angular, depth / target), True
    elevation = depth / target
    return max(angular, elevation if coordinated else min(.85, elevation)), coordinated and elevation >= 1
