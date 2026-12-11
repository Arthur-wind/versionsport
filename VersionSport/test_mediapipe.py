import mediapipe

print("MediaPipe version:", mediapipe.__version__)
print("\nAvailable attributes:")
for attr in dir(mediapipe):
    if not attr.startswith('_'):
        obj = getattr(mediapipe, attr)
        print(f"  {attr}: {type(obj)}")

print("\nTrying to create Pose...")
try:
    # 尝试直接使用mediapipe.Pose
    pose = mediapipe.Pose()
    print("Success with mediapipe.Pose()")
except Exception as e:
    print(f"Failed with mediapipe.Pose(): {e}")

    try:
        # 尝试使用mediapipe.solutions.pose
        import sys
        import os
        
        # 添加mediapipe路径
        mp_path = os.path.dirname(mediapipe.__file__)
        print(f"MediaPipe path: {mp_path}")
        
        # 尝试找到pose模块
        for root, dirs, files in os.walk(mp_path):
            if 'pose.py' in files:
                print(f"Found pose.py in: {root}")
                sys.path.insert(0, root)
                break
        
        from mediapipe.tasks import python
        from mediapipe.tasks.python import vision
        print("Found tasks.python.vision")
        
    except Exception as e2:
        print(f"Failed with tasks: {e2}")

        try:
            # 尝试另一种方式
            from mediapipe.python.solutions import pose as pose_module
            print("Success with mediapipe.python.solutions.pose")
            pose = pose_module.Pose()
        except Exception as e3:
            print(f"Failed with python.solutions: {e3}")
