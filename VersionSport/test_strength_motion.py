"""Exercise timing, visibility, support and score regressions with synthetic landmarks."""
import unittest
from unittest.mock import patch

from file_analyzer import FileAnalyzer
from strength_motion import DEPTHS
from test_scoring_pipeline import FRAME, landmarks, squat, pushup
from vision_core import PoseDetector


def frontal_push(depth):
    # 绕固定手腕屈肘，头部接近摄像头，投影髋部略高于肩膀。两踝被挡。
    shoulder = 105 + 64*depth
    p = {0: (160, shoulder+15)}
    for s, sign in enumerate((-1, 1)):
        p[11+s] = (160+sign*42, shoulder)
        p[13+s] = (160+sign*(60 + 36*depth), 155+22*depth)
        p[15+s] = (160+sign*72, 207)
        p[23+s] = (160+sign*25, 119+14*depth)
    return landmarks(p)


def projected_squat(d):
    # 正面深蹲，投影膝角即使在最低点仍大于 100°。
    return landmarks({11: (131, 55+80*d), 23: (130, 143+65*d),
                      25: (133+9*d, 213), 27: (134, 284)})


class StrengthTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.object(PoseDetector, '__init__', return_value=None))
        self.enterContext(patch.object(PoseDetector, 'find_pose', lambda _, frame, draw: frame))
        self.enterContext(patch.object(PoseDetector, 'find_position', lambda _, frame, draw: self.pose))

    def replay(self, poses, exercise='squat', step=.15):
        analyzer = FileAnalyzer.analyzer_factories[exercise]()
        out = []
        for i, self.pose in enumerate(poses):
            out.append(analyzer.analyze(FRAME, draw=False, timestamp=i*step))
        return out

    def test_front_pushup_no_invented_alignment_or_partial_return(self):
        poses = [frontal_push(v) for v in (0, .1, .4, .7, .9, 1, .9, .7, .4, .1, 0)]
        out = self.replay(poses, 'pushup')
        self.assertTrue(out[0]['capture_ready'])
        self.assertEqual(out[0]['capture_quality']['basis'], 'upper_body')
        self.assertEqual(out[7]['count'], 0)
        self.assertEqual(out[-1]['count'], 1)
        self.assertNotIn('alignment', out[-1]['summary']['detailed_scores_avg'])
        for p in poses:
            p[0][3] = .2
        self.assertEqual(self.replay(poses, 'pushup')[-1]['count'], 0)

    def test_projected_squat_uses_motion_and_keeps_measured_angles(self):
        self.assertTrue(DEPTHS)
        seq = [projected_squat(v) for v in (0, .15, .35, .62, .94, 1, .94, .62, .35, .15, 0)]
        out = self.replay(seq)
        self.assertGreater(min(r['angles']['left_knee'] for r in out), 100)
        self.assertEqual(out[-1]['count'], 1)
        with patch('strength_motion.DEPTHS', {}):
            self.assertEqual(self.replay(seq)[-1]['count'], 0)

    def test_zoom_and_stride_do_not_complete_a_squat(self):
        seq = []
        for d in (0, .3, .6, .8, 1, 1, .8, .6, .3, 0):
            p = squat(175)
            for i in (11, 23, 25):
                for j in (1, 2):
                    p[i][j] = p[27][j]+(p[i][j]-p[27][j])*(1-.42*d)
            seq.append(p)
        self.assertEqual(self.replay(seq)[-1]['count'], 0)
        seq = [squat(a) for a in (170, 150, 120, 90, 90, 120, 150, 170)]
        for p in seq[2:6]:
            p[27][1] += 80
        self.assertEqual(self.replay(seq)[-1]['count'], 0)

    def test_occlusion_preserves_only_supported_short_gap(self):
        for name, fn, joint in (('squat', squat, 25), ('pushup', pushup, 13)):
            poses = [fn(a) for a in (170, 152, 135, 115, 100, 90, 90, 100, 110, 120, 130, 145, 170)]
            for p in poses[8:11]:
                p[joint][3] = .21
            out = self.replay(poses, name, .1)
            self.assertTrue(all(not f['pose_detected'] and not f['capture_ready'] for f in out[8:11]))
            self.assertEqual(out[10]['count'], 0)
            self.assertEqual(out[-1]['count'], 1)
            self.assertEqual(self.replay(poses, name, .15)[-1]['count'], 0)
            poses[9] = []
            self.assertEqual(self.replay(poses, name, .1)[-1]['count'], 0)

    def test_gap_hiding_the_entire_peak_cannot_generate_credit(self):
        poses = [squat(a) for a in (170, 158, 145, 130, 110, 90, 95, 130, 140, 155, 170)]
        for p in poses[4:7]:
            p[25][3] = 0.
        self.assertIsNone(self.replay(poses, step=.1)[-1]['summary'])

    def test_side_confidence_reversal_does_not_splice_limbs(self):
        seq = []
        for i, a in enumerate((170, 148, 122, 98, 90, 106, 130, 148, 170)):
            pose = squat(a)
            for j in (11, 23, 25, 27):
                pose[j+1] = [j+1, pose[j][1]+9, pose[j][2], .70 if i < 3 else .99]
                pose[j][3] = .99 if i < 3 else .70
            seq.append(pose)
        self.assertEqual(self.replay(seq)[-1]['count'], 1)
        for p in seq[3:]:
            p[25][3] = 0.
        self.assertEqual(self.replay(seq)[-1]['count'], 0)


if __name__ == '__main__':
    unittest.main()
