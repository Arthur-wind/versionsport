# 视频回放执行记录

2026-12-21，本机时间。参数中的 $root 指隔离测试根目录，$lab 指只读数据，$py 和 $tool 的设置见[复现步骤](video.md)。各任务部分并行，时间为标准输出最后写入时刻。失败项仅保留首条异常，成功项保留标准输出。无姓名、账号、图像、逐帧关节、密码及签名。

## b1 · 17:25:07 · 退出码 1

```text
& $py -B -X utf8 $tool --app "$root/before" --lab "$lab" --out "$root/before-data" --version before --workers 4
ERROR subject_006_push_up_good_front 测评禁止连接外部服务
```

## b2 · 17:26:55 · 退出码 1

```text
& $py -B -X utf8 $tool --app "$root/before" --lab "$lab" --out "$root/before-data" --version before --workers 5
ERROR test2315 (400, '膝盖、脚踝看不清，请调整角度或移开遮挡')
```

## b3 · 17:35:54 · 退出码 0

```text
& $py -B -X utf8 $tool --app "$root/before" --lab "$lab" --out "$root/before-data" --version before --workers 6
('val1244', [('native', 0, 0, 0), ('work', 0, 0, 0)])
('val1257', [('native', 0, 0, 0), ('work', None, None, None)])
('train2737', [('native', 2, 2, 1), ('work', 1, 1, 1)])
('stu8_42', [('native', 0, 0, None), ('work', None, None, None)])
('subject_006_push_up_good_front', [('native', 10, 6, 6), ('work', 10, 10, 6)])
('subject_002_squat_good_diagonal', [('native', None, 8, 7), ('offline', 12, 8, 7), ('work', 9, 8, 7)])
('stu9_52', [('native', None, 0, None), ('offline', 0, 0, None)])
('stu7_45', [('native', 0, 0, 0), ('work', 0, 0, 0)])
('stu9_64', [('native', None, 14, 12), ('offline', 15, 14, 12)])
('stu4_69', [('native', 0, 0, None), ('work', 0, 0, 0)])
('stu6_63', [('native', None, 4, 4), ('offline', 4, 4, 4)])
('stu10_48', [('native', 3, 5, 4), ('work', 4, 5, 5)])
('stu9_48', [('native', None, 28, 25), ('offline', 28, 28, 25)])
('stu5_47', [('native', None, 14, 14), ('offline', 13, 14, 14)])
('stu8_70', [('native', None, 1, 1), ('offline', 1, 1, 1)])
('stu4_64', [('native', None, 0, 0), ('offline', 0, 0, 0)])
('stu8_71', [('native', 3, 3, 1), ('work', 1, 1, 1)])
('stu4_63', [('native', None, 6, 6), ('offline', 5, 6, 6)])
('stu5_62', [('native', None, 32, 28), ('offline', 30, 32, 28)])
('test2315', [('native', 0, 0, None), ('work', None, None, None)])
('test2320', [('native', 0, 0, None), ('work', None, None, None)])
('stu4_46', [('native', None, 38, 34), ('offline', 28, 38, 34)])
('stu9_71', [('native', 1, 1, 0), ('work', 0, 0, 0)])
('stu9_47', [('native', None, 3, 3), ('offline', 3, 3, 3)])
('stu8_45', [('native', 5, 2, 1), ('work', 1, 1, 1)])
('stu6_68', [('native', 6, 6, 6), ('work', 6, 6, 6)])
('stu6_65', [('native', None, 9, 6), ('offline', 10, 9, 6)])
('stu10_43', [('native', None, 17, 15), ('offline', 17, 17, 15)])
('train2659', [('native', 0, 0, None), ('work', None, None, None)])
('stu5_68', [('native', None, 10, 10), ('offline', 10, 10, 10)])
('train3899', [('native', 1, 1, 0), ('work', 0, 0, 0)])
('stu6_42', [('native', None, 8, 7), ('offline', 8, 8, 7)])
('stu6_39', [('native', None, 0, 0), ('offline', 0, 0, 0)])
('stu8_46', [('native', None, 20, 18), ('offline', 20, 20, 18)])
('stu4_68', [('native', None, 0, 0), ('offline', 0, 0, 0)])
('stu4_47', [('native', None, 33, 31), ('offline', 27, 33, 31)])
```

## a1 · 17:30:04 · 退出码 0

```text
& $py -B -X utf8 $tool --app "$root/after" --lab "$lab" --out "$root/after-data" --version after --workers 2 --ids test2315 train2737
('test2315', [('native', 0, 0, None), ('work', None, None, None)])
('train2737', [('native', 2, 2, 1), ('work', 1, 1, 1)])
```

## a2 · 17:38:23 · 退出码 0

```text
& $py -B -X utf8 $tool --app "$root/after" --lab "$lab" --out "$root/after-data" --version after --workers 4
('train2737', [('native', 2, 2, 1), ('work', 1, 1, 1)])
('stu8_42', [('native', 0, 0, None), ('work', None, None, None)])
('val1244', [('native', 0, 0, 0), ('work', 0, 0, 0)])
('val1257', [('native', 0, 0, 0), ('work', None, None, None)])
('subject_006_push_up_good_front', [('native', 10, 6, 10), ('work', 10, 10, 10)])
('subject_002_squat_good_diagonal', [('native', None, 8, 9), ('offline', 12, 8, 9), ('work', 9, 8, 9)])
('stu7_45', [('native', 0, 0, 0), ('work', 0, 0, 0)])
('stu9_64', [('native', None, 14, 12), ('offline', 15, 14, 12)])
('stu9_52', [('native', None, 0, None), ('offline', 0, 0, None)])
('stu4_69', [('native', 0, 0, None), ('work', 0, 0, 0)])
('stu6_63', [('native', None, 4, 3), ('offline', 4, 4, 3)])
('stu10_48', [('native', 3, 5, 4), ('work', 4, 5, 4)])
('stu9_48', [('native', None, 28, 25), ('offline', 28, 28, 25)])
('stu5_47', [('native', None, 14, 14), ('offline', 13, 14, 14)])
('stu4_64', [('native', None, 0, 0), ('offline', 0, 0, 0)])
('stu8_70', [('native', None, 1, 1), ('offline', 1, 1, 1)])
('stu5_62', [('native', None, 32, 28), ('offline', 30, 32, 28)])
('stu8_71', [('native', 3, 3, 1), ('work', 1, 1, 1)])
('test2315', [('native', 0, 0, None), ('work', None, None, None)])
('stu4_63', [('native', None, 6, 7), ('offline', 5, 6, 7)])
('test2320', [('native', 0, 0, None), ('work', None, None, None)])
('stu9_47', [('native', None, 3, 3), ('offline', 3, 3, 3)])
('stu4_46', [('native', None, 38, 36), ('offline', 28, 38, 36)])
('stu8_45', [('native', 5, 2, 1), ('work', 1, 1, 1)])
('stu9_71', [('native', 1, 1, 0), ('work', 0, 0, 0)])
('stu6_68', [('native', 6, 6, 6), ('work', 6, 6, 6)])
('stu6_65', [('native', None, 9, 7), ('offline', 10, 9, 7)])
('stu10_43', [('native', None, 17, 15), ('offline', 17, 17, 15)])
('stu6_42', [('native', None, 8, 7), ('offline', 8, 8, 7)])
('train2659', [('native', 0, 0, None), ('work', None, None, None)])
('stu5_68', [('native', None, 10, 10), ('offline', 10, 10, 10)])
('train3899', [('native', 1, 1, 0), ('work', 0, 0, 0)])
('stu6_39', [('native', None, 0, 0), ('offline', 0, 0, 0)])
('stu8_46', [('native', None, 20, 18), ('offline', 20, 20, 18)])
('stu4_68', [('native', None, 0, 0), ('offline', 0, 0, 0)])
('stu4_47', [('native', None, 33, 30), ('offline', 27, 33, 30)])
```

## ct1 · 17:35:38 · 退出码 1

```text
& $py -B -X utf8 $tool --app "$root/after" --lab "$lab" --out "$root/control-data" --version after --workers 2 --first-i420 "$root/after-data" --ids subject_002_squat_good_diagonal subject_006_push_up_good_front
ERROR subject_006_push_up_good_front dict() got multiple values for keyword argument 'version'
```

## ct2 · 17:36:14 · 退出码 0

```text
& $py -B -X utf8 $tool --app "$root/after" --lab "$lab" --out "$root/control-data" --version after --workers 2 --first-i420 "$root/after-data" --ids subject_002_squat_good_diagonal subject_006_push_up_good_front
('subject_006_push_up_good_front', [('native', 10, 6, 10), ('work', 10, 10, 10)])
('subject_002_squat_good_diagonal', [('native', None, 8, 9), ('offline', 12, 8, 9), ('work', 9, 9, 9)])
```

## ct3 · 17:37:22 · 退出码 0

```text
& $py -B -X utf8 $tool --app "$root/after" --lab "$lab" --out "$root/control-data" --version after --workers 3 --first-i420 "$root/after-data" --ids stu8_42 train2737 val1244 val1257 stu7_45 stu10_48 stu4_69 stu8_71 test2315 stu8_45 test2320
('val1244', [('native', 0, 0, 0), ('work', 0, 0, 0)])
('stu8_42', [('native', 0, 0, None), ('work', None, None, None)])
('train2737', [('native', 2, 2, 1), ('work', 1, 1, 1)])
('val1257', [('native', 0, 0, 0), ('work', None, None, None)])
('stu4_69', [('native', 0, 0, None), ('work', 0, 0, 0)])
('stu7_45', [('native', 0, 0, 0), ('work', 0, 0, 0)])
('stu8_71', [('native', 3, 3, 1), ('work', 1, 1, 1)])
('test2315', [('native', 0, 0, None), ('work', None, None, None)])
('stu10_48', [('native', 3, 4, 4), ('work', 4, 4, 4)])
('test2320', [('native', 0, 0, None), ('work', None, None, None)])
('stu8_45', [('native', 5, 2, 1), ('work', 1, 1, 1)])
```

## ct4 · 17:38:29 · 退出码 0

```text
& $py -B -X utf8 $tool --app "$root/after" --lab "$lab" --out "$root/control-data" --version after --workers 3 --first-i420 "$root/after-data" --ids stu6_68 stu9_71 train2659 train3899
('train2659', [('native', 0, 0, None), ('work', None, None, None)])
('stu9_71', [('native', 1, 1, 0), ('work', 0, 0, 0)])
('train3899', [('native', 1, 1, 0), ('work', 0, 0, 0)])
('stu6_68', [('native', 6, 6, 6), ('work', 6, 6, 6)])
```

## latest · 17:41:47 · 退出码 0

```text
& $py -B -X utf8 $tool --app "$root/latest" --lab "$lab" --out "$root/latest-data" --version after --workers 5 --ids subject_002_squat_good_diagonal subject_006_push_up_good_front stu10_48 stu8_42 stu8_71 stu9_64
('stu8_42', [('native', 0, 0, None), ('work', None, None, None)])
('stu8_71', [('native', 3, 3, 1), ('work', 1, 1, 1)])
('subject_006_push_up_good_front', [('native', 10, 6, 10), ('work', 10, 10, 10)])
('stu9_64', [('native', None, 14, 12), ('offline', 15, 14, 12)])
('subject_002_squat_good_diagonal', [('native', None, 8, 9), ('offline', 12, 8, 9), ('work', 9, 8, 9)])
('stu10_48', [('native', 3, 5, 4), ('work', 4, 5, 4)])
```

## 回放代码校验

基线来自 1f4b86b。以下是完整新版回放与末次六段复核分别使用的源文件 SHA-256。

| 文件 | 全量新版 | 末次复核 |
|---|---|---|
| VersionSport/api_server.py | `6f0062c88102a19a5c9216eefdaf6842b6ecabb9076b844bf2de2edfa2256e23` | `dfbea9c92b0cd109ac1224d15eaf1547c640398127c09d8f2f60afa9b83defd4` |
| VersionSport/file_analyzer.py | `b5be43f7060154637b21a63296801e52a3b3b99b7687ccdf021eced5249d4646` | `b5be43f7060154637b21a63296801e52a3b3b99b7687ccdf021eced5249d4646` |
| VersionSport/follow_frames.py | `0808e87e3d75e21bef7be37a626f17ed7a98b28c9df06d9a1ba8e78a1b564ed1` | `e9014c17dae02658d178587943b49631949efe6604f460e8e5451338236836f8` |
| VersionSport/follow_scores.py | `7585fff08f090ab70540b5bb2a0e296e452ce5bfc4ffbf8e3c565d96982eed04` | `3b881b065d9f5043eb4616ec299f83fb4a76c562d48eb9f462e30300346de355` |
| VersionSport/motion_session.py | `4cfa4aa7fcf7dbcd958b7ab98a6ed275c702216d709d221be3fb1327529c7a94` | `4cfa4aa7fcf7dbcd958b7ab98a6ed275c702216d709d221be3fb1327529c7a94` |
| VersionSport/motion_scoring.py | `72676b627475ceb0cdb469f46bbc60de5bec308619c86f3c2e5757ae1f14560f` | `226f0ce7ed59b062c63413c9a8f24d3fb176e9d2dcd4ac895a81010f072cd9b8` |
| VersionSport/exercise_analyzers.py | `cd37227575c7a5a1314ec43829450451d52e44881defb1e28cc2dca342c892f2` | `cd37227575c7a5a1314ec43829450451d52e44881defb1e28cc2dca342c892f2` |
| VersionSport/vision_core.py | `d97fe19c345e8621eaffe11d8112ddc799d28c6c0187f207b12905d347bd9332` | `d97fe19c345e8621eaffe11d8112ddc799d28c6c0187f207b12905d347bd9332` |
| VersionSport/live_scores.py | `51fd08f3a483c3f1111caec115fd9f59160bd7742747d52f3777ea2328681222` | `51fd08f3a483c3f1111caec115fd9f59160bd7742747d52f3777ea2328681222` |
| VersionSportMiniProgram/pages/realtime/realtime.js | `0a02c7d20c6d7ac5acd231381de4e72ec639e7889c784887bae41b24266d28ba` | `90375da98bd9420cedb84ada2eecaba69268e210585c3d5605a2eedb746269a2` |
| VersionSportMiniProgram/utils/follow-camera.js | `b13488f9cce9febd0295ba59c85df169f8d1a78f51dec9957a063be133a33158` | `39b28fa0545f570942680ca9fed174a420c91a8724f34401f0629f51a4ba3fee` |
| VersionSportMiniProgram/utils/capture-view.js | `f226fe48f690700c0bc97874b219ce45d567199a2314785fdd3b54c86f4e753c` | `a461ffa1f99ee75c70da350aaa0969ac8d9206dfaedadbbc5e98635096bbdf63` |
