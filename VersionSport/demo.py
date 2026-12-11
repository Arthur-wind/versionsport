import cv2
import mediapipe as mp

# 初始化 MediaPipe
mp_pose = mp.solutions.pose
mp_draw = mp.solutions.drawing_utils

pose = mp_pose.Pose(
    static_image_mode=False,
    model_complexity=1,
    smooth_landmarks=True
)

# 打开摄像头
cap = cv2.VideoCapture(0)

while cap.isOpened():
    success, frame = cap.read()

    if not success:
        break

    # BGR 转 RGB
    rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)

    # 姿态识别
    results = pose.process(rgb)

    # 如果检测到人体
    if results.pose_landmarks:

        # 画骨架
        mp_draw.draw_landmarks(
            frame,
            results.pose_landmarks,
            mp_pose.POSE_CONNECTIONS
        )

    # 显示画面
    cv2.imshow("Pose Detection", frame)

    if cv2.waitKey(1) & 0xFF == 27:
        break

cap.release()
cv2.destroyAllWindows()