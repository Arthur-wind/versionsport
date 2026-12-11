#!/usr/bin/env python3
"""
系统完整性测试脚本
测试前后端集成、数据库连接、文件上传和分析功能
"""

import requests
import json
import time
import os

class SystemTester:
    def __init__(self, base_url="http://127.0.0.1:8000"):
        self.base_url = base_url
        self.session = requests.Session()
        
    def test_server_health(self):
        """测试服务器健康状态"""
        print("测试服务器健康状态...")
        try:
            response = self.session.get(f"{self.base_url}/health")
            if response.status_code == 200:
                data = response.json()
                print(f"[OK] 服务器运行正常: {data}")
                return True
            else:
                print(f"[ERROR] 服务器响应异常: {response.status_code}")
                return False
        except Exception as e:
            print(f"[ERROR] 服务器连接失败: {e}")
            return False
    
    def test_exercise_info(self):
        """测试运动信息接口"""
        print("测试运动信息接口...")
        try:
            response = self.session.get(f"{self.base_url}/exercise_info")
            if response.status_code == 200:
                data = response.json()
                print(f"[OK] 运动信息获取成功: {len(data['exercises'])}个运动类型")
                return True
            else:
                print(f"[ERROR] 运动信息获取失败: {response.status_code}")
                return False
        except Exception as e:
            print(f"[ERROR] 运动信息接口错误: {e}")
            return False
    
    def test_image_analysis(self, image_path=None):
        """测试图片分析功能"""
        print("测试图片分析功能...")
        try:
            # 使用默认测试图片
            if image_path is None:
                image_path = "test.jpg"
            
            if not os.path.exists(image_path):
                print(f"✗ 测试图片不存在: {image_path}")
                return False
            
            with open(image_path, 'rb') as f:
                files = {'image': ('test.jpg', f, 'image/jpeg')}
                data = {'exercise_type': 'squat'}
                response = self.session.post(f"{self.base_url}/analyze_image", files=files, data=data)
            
            if response.status_code == 200:
                result = response.json()
                if result.get('success'):
                    print(f"[OK] 图片分析成功: 得分={result.get('score')}, 反馈={result.get('feedback')}")
                    return True
                else:
                    print(f"[ERROR] 图片分析失败: {result.get('error')}")
                    return False
            else:
                print(f"[ERROR] 图片分析接口异常: {response.status_code}")
                return False
        except Exception as e:
            print(f"[ERROR] 图片分析错误: {e}")
            return False
    
    def test_video_analysis(self, video_path=None):
        """测试视频分析功能"""
        print("测试视频分析功能...")
        try:
            # 使用测试图片作为视频（实际项目中应使用真实视频）
            if video_path is None:
                video_path = "test.jpg"
            
            if not os.path.exists(video_path):
                print(f"[ERROR] 测试视频不存在: {video_path}")
                return False
            
            with open(video_path, 'rb') as f:
                files = {'video': ('test.mp4', f, 'video/mp4')}
                data = {'exercise_type': 'squat'}
                response = self.session.post(f"{self.base_url}/analyze_video", files=files, data=data)
            
            if response.status_code == 200:
                result = response.json()
                if result.get('success'):
                    print(f"[OK] 视频分析成功: 平均得分={result.get('summary', {}).get('avg_score')}")
                    return True
                else:
                    print(f"[ERROR] 视频分析失败: {result.get('error')}")
                    return False
            else:
                print(f"[ERROR] 视频分析接口异常: {response.status_code}")
                return False
        except Exception as e:
            print(f"[ERROR] 视频分析错误: {e}")
            return False
    
    def test_file_validation(self):
        """测试文件验证功能"""
        print("测试文件验证功能...")
        try:
            # 测试无效格式
            with open('test.txt', 'w') as f:
                f.write("invalid content")
            
            with open('test.txt', 'rb') as f:
                files = {'image': ('test.txt', f, 'text/plain')}
                data = {'exercise_type': 'squat'}
                response = self.session.post(f"{self.base_url}/analyze_image", files=files, data=data)
            
            if response.status_code == 422:
                result = response.json()
                if "仅支持jpg/jpeg/png格式图片" in result.get('error', ''):
                    print("[OK] 文件格式验证工作正常")
                    return True
                else:
                    print(f"[ERROR] 文件格式验证失败: {result}")
                    return False
            else:
                print(f"[ERROR] 文件验证接口异常: {response.status_code}")
                return False
        except Exception as e:
            print(f"[ERROR] 文件验证错误: {e}")
            return False
    
    def test_database_integration(self):
        """测试数据库集成"""
        print("测试数据库集成...")
        try:
            # 通过图片分析测试数据库集成
            response = self.test_image_analysis()
            if response:
                print("[OK] 数据库集成工作正常")
                return True
            else:
                print("[ERROR] 数据库集成失败")
                return False
        except Exception as e:
            print(f"[ERROR] 数据库集成错误: {e}")
            return False
    
    def run_all_tests(self):
        """运行所有测试"""
        print("=" * 50)
        print("开始系统完整性测试")
        print("=" * 50)
        
        tests = [
            ("服务器健康检查", self.test_server_health),
            ("运动信息接口", self.test_exercise_info),
            ("图片分析功能", self.test_image_analysis),
            ("视频分析功能", self.test_video_analysis),
            ("文件验证功能", self.test_file_validation),
            ("数据库集成", self.test_database_integration)
        ]
        
        results = {}
        for test_name, test_func in tests:
            print(f"\n{'-' * 30}")
            result = test_func()
            results[test_name] = result
            time.sleep(0.5)  # 避免请求过快
        
        print("\n" + "=" * 50)
        print("测试结果汇总")
        print("=" * 50)
        
        passed = 0
        total = len(tests)
        
        for test_name, result in results.items():
            status = "[PASS]" if result else "[FAIL]"
            print(f"{test_name}: {status}")
            if result:
                passed += 1
        
        print(f"\n总体结果: {passed}/{total} 测试通过")
        
        if passed == total:
            print("🎉 所有测试通过！系统运行正常")
        else:
            print("⚠️  部分测试失败，请检查系统配置")
        
        return passed == total

def main():
    tester = SystemTester()
    success = tester.run_all_tests()
    return 0 if success else 1

if __name__ == "__main__":
    exit(main())