import cv2
import numpy as np
from PIL import Image, ImageFont, ImageDraw
from exercise_analyzers import SquatAnalyzer, PushupAnalyzer, PlankAnalyzer
from vision_core import ScoringSystem


def put_chinese_text(img, text, position, font_size=30, color=(255, 255, 255)):
    """在OpenCV图像上绘制中文文本"""
    img_pil = Image.fromarray(cv2.cvtColor(img, cv2.COLOR_BGR2RGB))
    draw = ImageDraw.Draw(img_pil)
    
    try:
        # 尝试使用系统字体
        font = ImageFont.truetype("msyh.ttc", font_size)  # 微软雅黑
    except:
        try:
            font = ImageFont.truetype("simhei.ttf", font_size)  # 黑体
        except:
            try:
                font = ImageFont.truetype("arialuni.ttf", font_size)  # Arial Unicode
            except:
                font = ImageFont.load_default()
    
    draw.text(position, text, font=font, fill=color)
    img = cv2.cvtColor(np.array(img_pil), cv2.COLOR_RGB2BGR)
    return img


def run_exercise_demo(exercise_type="squat"):
    cap = cv2.VideoCapture(0)
    
    analyzers = {
        "squat": SquatAnalyzer(),
        "pushup": PushupAnalyzer(),
        "plank": PlankAnalyzer()
    }
    
    analyzer = analyzers.get(exercise_type)
    if not analyzer:
        print(f"不支持的运动类型: {exercise_type}")
        return
    
    exercise_names = {
        "squat": "深蹲训练",
        "pushup": "俯卧撑训练", 
        "plank": "平板支撑训练"
    }
    
    print(f"开始{exercise_names.get(exercise_type, exercise_type)}...")
    print("按ESC退出，按R重置计数器")
    
    while True:
        success, frame = cap.read()
        if not success:
            break
        
        result = analyzer.analyze(frame, draw=True)
        img = result['img']
        
        grade, color = ScoringSystem.get_grade(result['score'])
        
        cv2.rectangle(img, (0, 0), (450, 220), (0, 0, 0), -1)
        
        y_offset = 40
        img = put_chinese_text(img, f"运动: {exercise_names.get(exercise_type, exercise_type)}", 
                               (15, y_offset), font_size=24, color=(255, 255, 255))
        
        y_offset += 40
        img = put_chinese_text(img, f"计数: {result['count']}", 
                               (15, y_offset), font_size=32, color=(0, 255, 0))
        
        y_offset += 45
        img = put_chinese_text(img, f"得分: {result['score']:.1f} ({grade})", 
                               (15, y_offset), font_size=32, color=color)
        
        y_offset += 45
        img = put_chinese_text(img, f"提示: {result['feedback']}", 
                               (15, y_offset), font_size=24, color=(255, 255, 0))
        
        if exercise_type == "plank":
            y_offset += 40
            img = put_chinese_text(img, f"坚持时间: {result.get('hold_time', 0)}秒", 
                                   (15, y_offset), font_size=24, color=(0, 255, 255))
        
        if 'detailed_scores' in result:
            y_pos = img.shape[0] - 120
            detailed = result['detailed_scores']
            img = put_chinese_text(img, f"角度: {detailed.get('angle', 0):.1f}", 
                                   (15, y_pos), font_size=18, color=(200, 200, 200))
            img = put_chinese_text(img, f"幅度: {detailed.get('amplitude', 0):.1f}", 
                                   (15, y_pos + 25), font_size=18, color=(200, 200, 200))
            img = put_chinese_text(img, f"速度: {detailed.get('speed', 0):.1f}", 
                                   (15, y_pos + 50), font_size=18, color=(200, 200, 200))
            img = put_chinese_text(img, f"对称: {detailed.get('symmetry', 0):.1f}", 
                                   (15, y_pos + 75), font_size=18, color=(200, 200, 200))
        
        cv2.imshow('AI运动识别', img)
        
        key = cv2.waitKey(1) & 0xFF
        if key == 27:
            break
        elif key == ord('r'):
            if exercise_type == "plank":
                analyzer.reset()
            print("计数器已重置")
    
    cap.release()
    cv2.destroyAllWindows()


if __name__ == "__main__":
    import sys
    
    if len(sys.argv) > 1:
        exercise_type = sys.argv[1]
        if exercise_type not in ["squat", "pushup", "plank"]:
            print("使用方法: python demo_enhanced.py [squat|pushup|plank]")
            sys.exit(1)
    else:
        print("请选择运动类型:")
        print("1. 深蹲")
        print("2. 俯卧撑")
        print("3. 平板支撑")
        
        choice = input("输入选择 (1/2/3): ").strip()
        
        exercise_map = {
            "1": "squat",
            "2": "pushup", 
            "3": "plank"
        }
        
        exercise_type = exercise_map.get(choice, "squat")
    
    run_exercise_demo(exercise_type)
