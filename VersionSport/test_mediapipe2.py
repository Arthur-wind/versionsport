import os
import mediapipe

mp_path = os.path.dirname(mediapipe.__file__)
print(f"MediaPipe installed at: {mp_path}")

# 查找可用的模块
print("\nSearching for pose module...")
for root, dirs, files in os.walk(mp_path):
    if 'pose' in root:
        print(f"Found 'pose' in: {root}")
    if 'solutions' in root:
        print(f"Found 'solutions' in: {root}")
        if os.path.isdir(root):
            print(f"  Contents: {os.listdir(root)}")

# 尝试不同的导入方式
print("\n\nTrying different import methods:")

try:
    print("1. Trying: import mediapipe as mp; mp.solutions.pose")
    import mediapipe as mp
    result = mp.solutions.pose
    print(f"   Result: {result}")
except Exception as e:
    print(f"   Error: {e}")

try:
    print("2. Trying: from mediapipe.solutions import pose")
    from mediapipe.solutions import pose
    print(f"   Success! {pose}")
except Exception as e:
    print(f"   Error: {e}")

try:
    print("3. Trying: from mediapipe import solutions")
    from mediapipe import solutions
    print(f"   Success! {solutions}")
    print(f"   dir(solutions): {dir(solutions)}")
except Exception as e:
    print(f"   Error: {e}")
