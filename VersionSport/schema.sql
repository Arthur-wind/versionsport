-- Select the application database before running this file.
-- The service creates its feature tables on startup.

CREATE TABLE IF NOT EXISTS users (
    id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    username VARCHAR(50) NOT NULL,
    password VARCHAR(255) NOT NULL,
    email VARCHAR(100) NOT NULL,
    avatar_url VARCHAR(255) DEFAULT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    phone VARCHAR(20) DEFAULT NULL,
    phone_verified_at DATETIME(6) DEFAULT NULL,
    gender VARCHAR(10) DEFAULT NULL,
    height_cm INT DEFAULT NULL,
    weight_kg DECIMAL(5,1) DEFAULT NULL,
    age INT DEFAULT NULL,
    login_type VARCHAR(20) NOT NULL DEFAULT 'account',
    wechat_openid VARCHAR(100) DEFAULT NULL,
    UNIQUE KEY username (username),
    UNIQUE KEY email (email),
    UNIQUE KEY uk_users_phone (phone),
    UNIQUE KEY uk_users_wechat_openid (wechat_openid)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS exercise_records (
    id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    exercise_type VARCHAR(20) NOT NULL,
    score DECIMAL(5,2) DEFAULT NULL,
    record_source VARCHAR(16) DEFAULT NULL,
    plan_id INT DEFAULT NULL,
    weight_kg_snapshot DECIMAL(5,1) DEFAULT NULL,
    count INT NOT NULL,
    duration INT DEFAULT NULL,
    video_path VARCHAR(255) DEFAULT NULL,
    image_path VARCHAR(255) DEFAULT NULL,
    feedback TEXT,
    client_record_key VARCHAR(100) DEFAULT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    KEY idx_exercise_type (exercise_type),
    KEY idx_user_id (user_id),
    UNIQUE KEY uk_exercise_client_record (user_id, client_record_key),
    CONSTRAINT exercise_records_ibfk_1 FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS exercise_images (
    id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    exercise_type VARCHAR(20) NOT NULL,
    image_path VARCHAR(255) NOT NULL,
    description TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uk_exercise_image (exercise_type, image_path)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO exercise_images (exercise_type, image_path, description)
SELECT seed.exercise_type, seed.image_path, seed.description
FROM (
    SELECT 'squat' AS exercise_type, 'images/squat.png' AS image_path, '深蹲标准动作示意图' AS description
    UNION ALL SELECT 'pushup', 'images/pushup.png', '俯卧撑标准动作示意图'
    UNION ALL SELECT 'plank', 'images/plank.png', '平板支撑标准动作示意图'
    UNION ALL SELECT 'lunge', 'images/lunge.png', '弓步蹲标准动作示意图'
    UNION ALL SELECT 'jumping_jack', 'images/jumping_jack.png', '开合跳标准动作示意图'
    UNION ALL SELECT 'shoulder_press', 'images/shoulder_press.png', '肩上推举标准动作示意图'
    UNION ALL SELECT 'bicep_curl', 'images/bicep_curl.png', '二头弯举标准动作示意图'
) AS seed
WHERE NOT EXISTS (
    SELECT 1 FROM exercise_images AS image
    WHERE image.exercise_type = seed.exercise_type AND image.image_path = seed.image_path
);

CREATE TABLE IF NOT EXISTS body_measurements (
    user_id INT NOT NULL,
    measured_on DATE NOT NULL,
    weight_kg DECIMAL(5,1) DEFAULT NULL,
    waist_cm DECIMAL(5,1) DEFAULT NULL,
    hip_cm DECIMAL(5,1) DEFAULT NULL,
    revision BIGINT UNSIGNED NOT NULL,
    PRIMARY KEY (user_id, measured_on),
    CONSTRAINT fk_body_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
