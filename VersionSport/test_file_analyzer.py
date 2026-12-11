import requests
import base64


def test_analyze_image():
    url = "http://localhost:8000/analyze_image"
    
    test_image_path = "test_image.jpg"
    
    try:
        with open(test_image_path, "rb") as f:
            files = {"image": ("test_image.jpg", f, "image/jpeg")}
            params = {"exercise_type": "squat"}
            
            response = requests.post(url, files=files, params=params)
            
            print("Image Analysis Test:")
            print(f"Status Code: {response.status_code}")
            print(f"Response: {response.json()}")
            
    except FileNotFoundError:
        print(f"测试图片 {test_image_path} 不存在，跳过图片测试")
    except Exception as e:
        print(f"图片测试出错: {e}")


def test_analyze_video():
    url = "http://localhost:8000/analyze_video"
    
    test_video_path = "test_video.mp4"
    
    try:
        with open(test_video_path, "rb") as f:
            files = {"video": ("test_video.mp4", f, "video/mp4")}
            params = {"exercise_type": "squat"}
            
            response = requests.post(url, files=files, params=params)
            
            print("\nVideo Analysis Test:")
            print(f"Status Code: {response.status_code}")
            result = response.json()
            print(f"Success: {result.get('success')}")
            
            if result.get('success'):
                summary = result.get('summary', {})
                print(f"Total Frames: {summary.get('total_frames')}")
                print(f"Analyzed Frames: {summary.get('analyzed_frames')}")
                print(f"Final Count: {summary.get('final_count')}")
                print(f"Average Score: {summary.get('avg_score')}")
                print(f"Max Score: {summary.get('max_score')}")
                print(f"Most Common Feedback: {summary.get('most_common_feedback')}")
            
    except FileNotFoundError:
        print(f"测试视频 {test_video_path} 不存在，跳过视频测试")
    except Exception as e:
        print(f"视频测试出错: {e}")


if __name__ == "__main__":
    print("开始测试文件分析接口...\n")
    test_analyze_image()
    test_analyze_video()
    print("\n测试完成！")
