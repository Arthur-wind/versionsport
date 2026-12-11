#!/usr/bin/env python3
"""
数据库连接监控工具
用于监控数据库连接状态和服务器运行情况
"""

import mysql.connector
import mysql.connector.pooling
import time
import requests
import json

class DatabaseMonitor:
    def __init__(self):
        # 数据库配置
        self.db_config = {
            "host": "localhost",
            "user": "root",
            "password": "root",
            "database": "versionsport_db",
            "pool_name": "versionsport_pool",
            "pool_size": 5,
            "pool_reset_session": True,
            "autocommit": False,
            "charset": "utf8mb4"
        }
        self.db_pool = None
        
    def initialize_pool(self):
        """初始化连接池"""
        try:
            if self.db_pool is None:
                self.db_pool = mysql.connector.pooling.MySQLConnectionPool(**self.db_config)
                print("[OK] 数据库连接池初始化成功")
                return True
            return True
        except Exception as e:
            print(f"[ERROR] 数据库连接池初始化失败: {e}")
            return False
    
    def check_connection_status(self):
        """检查连接状态"""
        try:
            if self.db_pool is None:
                return False
            
            # 获取连接并测试
            conn = self.db_pool.get_connection()
            if conn.is_connected():
                conn.close()
                return True
            return False
        except Exception as e:
            print(f"[ERROR] 数据库连接检查失败: {e}")
            return False
    
    def get_pool_info(self):
        """获取连接池信息"""
        if self.db_pool:
            return {
                "pool_name": self.db_pool.pool_name,
                "pool_size": self.db_pool.pool_size,
                "active_connections": getattr(self.db_pool, '_cnx_queue', type('MockQueue', (), {'qsize': lambda: 0}())).qsize() if hasattr(self.db_pool, '_cnx_queue') else 0,
                "max_connections": self.db_pool.pool_size
            }
        return None
    
    def create_test_record(self):
        """创建测试记录"""
        try:
            conn = self.db_pool.get_connection()
            cursor = conn.cursor()
            
            query = """
            INSERT INTO exercise_records 
            (user_id, exercise_type, score, count, feedback) 
            VALUES (%s, %s, %s, %s, %s)
            """
            values = (1, "monitor", 100, 1, "连接测试记录")
            
            cursor.execute(query, values)
            conn.commit()
            
            # 查询刚才插入的记录
            cursor.execute("SELECT * FROM exercise_records WHERE id = LAST_INSERT_ID()")
            record = cursor.fetchone()
            cursor.close()
            conn.close()
            
            return record
        except Exception as e:
            print(f"[ERROR] 创建测试记录失败: {e}")
            return None
    
    def cleanup_test_records(self):
        """清理测试记录"""
        try:
            conn = self.db_pool.get_connection()
            cursor = conn.cursor()
            
            # 删除监控测试记录
            cursor.execute("DELETE FROM exercise_records WHERE exercise_type = 'monitor' AND feedback = '连接测试记录'")
            conn.commit()
            affected_rows = cursor.rowcount
            cursor.close()
            conn.close()
            
            return affected_rows
        except Exception as e:
            print(f"[ERROR] 清理测试记录失败: {e}")
            return 0

class ServerMonitor:
    def __init__(self, server_url="http://127.0.0.1:8000"):
        self.server_url = server_url
    
    def check_server_status(self):
        """检查服务器状态"""
        try:
            response = requests.get(f"{self.server_url}/health", timeout=5)
            if response.status_code == 200:
                return response.json()
            else:
                return {"status": "error", "message": f"HTTP {response.status_code}"}
        except Exception as e:
            return {"status": "error", "message": str(e)}
    
    def test_api_endpoint(self, endpoint="/analyze_image", exercise_type="squat"):
        """测试API接口"""
        try:
            # 使用测试图片进行测试
            with open("test.jpg", "rb") as f:
                files = {"image": ("test.jpg", f, "image/jpeg")}
                data = {"exercise_type": exercise_type}
                response = requests.post(f"{self.server_url}{endpoint}", files=files, data=data, timeout=10)
            
            return {
                "status_code": response.status_code,
                "response": response.json() if response.headers.get('content-type', '').startswith('application/json') else response.text
            }
        except Exception as e:
            return {"status": "error", "message": str(e)}

def main():
    print("=" * 60)
    print("数据库连接监控工具")
    print("=" * 60)
    
    # 初始化监控器
    db_monitor = DatabaseMonitor()
    server_monitor = ServerMonitor()
    
    # 1. 初始化数据库连接池
    print("\n1. 初始化数据库连接池...")
    if not db_monitor.initialize_pool():
        print("[ERROR] 无法初始化数据库连接池")
        return
    
    # 2. 检查连接状态
    print("\n2. 检查数据库连接状态...")
    if db_monitor.check_connection_status():
        print("[OK] 数据库连接正常")
    else:
        print("[ERROR] 数据库连接失败")
        return
    
    # 3. 获取连接池信息
    print("\n3. 数据库连接池信息...")
    pool_info = db_monitor.get_pool_info()
    if pool_info:
        print(f"连接池名称: {pool_info['pool_name']}")
        print(f"连接池大小: {pool_info['pool_size']}")
        print(f"当前活动连接: {pool_info['active_connections']}")
        print(f"最大连接数: {pool_info['max_connections']}")
    
    # 4. 检查服务器状态
    print("\n4. 检查服务器状态...")
    server_status = server_monitor.check_server_status()
    if server_status.get("status") == "healthy":
        print(f"[OK] 服务器运行正常")
        print(f"   活跃会话: {server_status.get('active_sessions', 0)}")
        print(f"   支持运动: {server_status.get('supported_exercises', [])}")
    else:
        print(f"[ERROR] 服务器状态异常: {server_status.get('message', '未知错误')}")
    
    # 5. 数据库连接测试
    print("\n5. 数据库连接测试...")
    test_record = db_monitor.create_test_record()
    if test_record:
        print(f"[OK] 数据库连接测试成功，记录ID: {test_record[0]}")
        print(f"   用户ID: {test_record[1]}")
        print(f"   运动类型: {test_record[2]}")
        print(f"   得分: {test_record[3]}")
        print(f"   计数: {test_record[4]}")
        
        # 清理测试记录
        cleaned = db_monitor.cleanup_test_records()
        print(f"[OK] 清理了 {cleaned} 条测试记录")
    else:
        print("[ERROR] 数据库连接测试失败")
    
    # 6. API接口测试
    print("\n6. API接口测试...")
    api_test = server_monitor.test_api_endpoint()
    if api_test.get("status_code") == 200:
        result = api_test.get("response", {})
        if result.get("success"):
            print(f"[OK] API接口测试成功")
            print(f"   运动类型: {result.get('exercise_type')}")
            print(f"   得分: {result.get('score')}")
            print(f"   反馈: {result.get('feedback')}")
        else:
            print(f"[WARNING] API接口测试返回异常结果: {result.get('error')}")
    else:
        print(f"[ERROR] API接口测试失败: {api_test}")
    
    # 7. 持续监控模式
    print("\n" + "=" * 60)
    print("持续监控模式 (按 Ctrl+C 退出)")
    print("=" * 60)
    
    try:
        while True:
            # 检查数据库连接
            db_status = "OK" if db_monitor.check_connection_status() else "ERROR"
            print(f"[{time.strftime('%H:%M:%S')}] 数据库连接: {db_status}")
            
            # 检查服务器状态
            server_info = server_monitor.check_server_status()
            server_status = server_info.get("status", "unknown")
            print(f"[{time.strftime('%H:%M:%S')}] 服务器状态: {server_status}")
            
            time.sleep(5)  # 每5秒检查一次
            
    except KeyboardInterrupt:
        print("\n\n监控已停止")

if __name__ == "__main__":
    main()