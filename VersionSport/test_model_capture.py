"""Tests for model-backed inference and existing score boundaries."""
import math
import unittest
from unittest.mock import patch

import numpy as np

from form_review import FormWindow, models
from motion_scoring import JUMP_MODEL
from vision_core import PoseDetector
from file_analyzer import FileAnalyzer
from test_scoring_pipeline import FRAME, bicep_curl, jumping_jack


def curl(left, right):
    pose = bicep_curl(left)
    other = bicep_curl(right)
    for j in (11, 13, 15, 23):
        _, x, y, v = other[j]
        pose[j+1] = [j+1, 320-x, y, v]
    return pose


def jump(angle, still=False):
    pose = jumping_jack(angle)
    half = 13 if still else 13 + .31 * angle
    pose[27][1], pose[28][1] = 150-half, 150+half
    return pose


class ModelCaptureTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.object(PoseDetector, '__init__', return_value=None))
        self.enterContext(patch.object(PoseDetector, 'find_pose', lambda _, frame, draw: frame))
        self.enterContext(patch.object(PoseDetector, 'find_position', lambda _, frame, draw: self.points))

    def run_frames(self, exercise, poses, step=.2):
        analyzer = FileAnalyzer.analyzer_factories[exercise]()
        out = []
        for i, p in enumerate(poses):
            self.points = p
            out.append(analyzer.analyze(FRAME, False, timestamp=step*i))
        return analyzer, out

    def test_alternating_and_synchronized(self):
        cycle = [170, 140, 100, 70, 55, 80, 115, 140, 170]
        poses = [curl(a, 170) for a in cycle] + [curl(170, a) for a in cycle]
        poses += [curl(a, a) for a in cycle]
        _, out = self.run_frames('bicep_curl', poses)
        self.assertEqual([out[k]['count'] for k in (8, 17, 26)], [1, 2, 3])
        self.assertNotIn('symmetry', out[4]['detailed_scores'])
        self.assertIn('symmetry', out[22]['detailed_scores'])

    def test_no_curl_by_switching_side_or_swinging_arms(self):
        poses = [curl(a, 170) for a in (170, 130, 95, 60)] + [curl(170, a) for a in (60, 100, 130, 170)]
        self.assertEqual(self.run_frames('bicep_curl', poses)[1][-1]['count'], 0)
        poses = [curl(a, 170) for a in (170, 140, 100, 70, 55, 80, 115, 140, 170)]
        for pose in poses:
            pose[15][2] = 185 - min(6, 185 - pose[15][2])
        self.assertEqual(self.run_frames('bicep_curl', poses)[1][-1]['count'], 0)

    def test_adaptive_open_without_modifying_angle_or_faking_feet(self):
        self.assertIsNotNone(JUMP_MODEL)
        angles = [5, 31, 70, 105, 135, 135, 110, 85, 48, 20]
        _, out = self.run_frames('jumping_jack', [jump(a) for a in angles], .1)
        self.assertEqual(out[-1]['count'], 1)
        self.assertEqual(out[4]['angles']['arm_open'], 135)
        _, still = self.run_frames('jumping_jack', [jump(a, True) for a in angles], .1)
        self.assertEqual(still[-1]['count'], 0)
        with patch('motion_scoring.JUMP_MODEL', None):
            _, old = self.run_frames('jumping_jack', [jump(a) for a in angles], .1)
            self.assertEqual(old[-1]['count'], 0)

    def test_form_is_transient_and_does_not_affect_grades(self):
        self.assertEqual(set(models()), {'bicep_curl', 'pushup', 'shoulder_press'})
        poses = [curl(a, a) for a in [170, 140, 100, 70, 55, 80, 115, 140, 170] * 5]
        analyzer, out = self.run_frames("bicep_curl", poses)
        self.assertTrue(all(r.get("form_review") is None for r in out[:20]))
        self.assertIn(out[-1]["form_review"]["label"], ("good", "bad"))
        self.assertEqual(set(out[-1]["form_review"]), {"model", "label"})
        analyzer.begin_work(9)
        self.assertIsNone(analyzer.analyze(FRAME, False, timestamp=9).get("form_review"))
        with patch('form_review.models', return_value={}):
            _, plain = self.run_frames("bicep_curl", poses)
        self.assertIsNone(plain[-1]['form_review'])
        self.assertEqual(out[-1]['summary'], plain[-1]['summary'])

    def test_no_classification_from_static_bad_time_or_disconnected_segments(self):
        window = FormWindow("bicep_curl")
        for i in range(60):
            self.assertIsNone(window.update(curl(120, 120), FRAME, i*.2))
        for i in range(18):
            self.assertIsNone(window.update(curl(120 + 50*math.cos(i), 165), FRAME, 20+i*.2))
        self.assertIsNone(window.update([], FRAME, 24))
        self.assertIsNone(window.update(curl(90, 90), FRAME, math.nan))
        self.assertFalse(window.frames)

    def test_mirror_and_scale_invariance(self):
        one, two = FormWindow("shoulder_press"), FormWindow("shoulder_press")
        for i in range(36):
            points = curl(120 + 50*math.cos(i), 120 + 50*math.cos(i))
            mirrored = [[j, 640 - x*2, y*2, c] for j, x, y, c in points]
            one.sample(points, FRAME, i*.2)
            two.sample(mirrored, np.zeros((640, 640), np.uint8), i*.2)
        np.testing.assert_allclose(one.vector(), two.vector(), atol=1e-7)


if __name__ == '__main__':
    unittest.main()
