#!/usr/bin/env python3
"""
简单的服务器和数据库连接状态监控工具
"""

import requests
import mysql.connector
import time
import json

def check_server_status():
    """检查服务器状态"""
    try:
        response = requests.get('http://127.0.0.1:8000/health', timeout=5)
        if response.status_code == 200:
            return response.json()
        else:
            return {"status": "error", "message": f"HTTP {response.status_code}"}
    except Exception as e:
        return {"status": "error", "message": str(e)}

def check_database_status():
    """检查数据库状态"""
    try:
        conn = mysql.connector.connect(
            host='localhost',
            user='root',
            password='root',
            database='versionsport_db'
        )
        cursor = conn.cursor()
        cursor.execute("SELECT 1")
        result = cursor.fetchone()
        cursor.close()
        conn.close()
        return {"status": "connected", "message": "数据库连接正常"}
    except Exception as e:
        return {"status": "error", "message": str(e)}

def test_database_connection_pool():
    """测试数据库连接池"""
    try:
        import mysql.connector.pooling
        pool_config = {
            "host": "localhost",
            "user": "root",
            "password": "root",
            "database": "versionsport_db",
            "pool_name": "versionsport_pool",
            "pool_size": 5,
            "pool_reset_session": True,
            "charset": "utf8mb4"
        }
        
        pool = mysql.connector.pooling.MySQLConnectionPool(**pool_config)
        
        # 获取连接
        conn = pool.get_connection()
        cursor = conn.cursor()
        cursor.execute("SELECT COUNT(*) FROM exercise_records")
        count = cursor.fetchone()[0]
        cursor.close()
        conn.close()
        
        # 关闭连接池
        pool.close()
        
        return {"status": "connected", "message": f"连接池正常，记录数: {count}"}
    except Exception as e:
        return {"status": "error", "message": str(e)}

def main():
    print("=" * 50)
    print("服务器和数据库连接状态监控")
    print("=" * 50)
    
    while True:
        # 检查服务器状态
        server_status = check_server_status()
        print(f"[{time.strftime('%H:%M:%S')}] 服务器状态: {server_status.get('status', 'unknown')}")
        
        if server_status.get('status') == 'healthy':
            print(f"   支持运动: {server_status.get('supported_exercises', [])}")
            print(f"   活跃会话: {server_status.get('active_sessions', 0)}")
            if 'database_status' in server_status:
                print(f"   数据库状态: {server_status.get('database_status')}")
        
        # 检查数据库状态
        db_status = check_database_status()
        print(f"[{time.strftime('%H:%M:%S')}] 数据库状态: {db_status.get('status', 'unknown')}")
        
        # 测试连接池
        pool_status = test_database_connection_pool()
        print(f"[{time.strftime('%H:%M:%S')}] 连接池状态: {pool_status.get('status', 'unknown')}")
        
        print("-" * 50)
        time.sleep(10)  # 每10秒检查一次

if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("\n监控已停止")