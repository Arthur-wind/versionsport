-- MySQL dump 10.13  Distrib 8.0.21, for Win64 (x86_64)
--
-- Host: localhost    Database: versionsport_db
-- ------------------------------------------------------
-- Server version	8.0.21

/*!40101 SET @OLD_CHARACTER_SET_CLIENT=@@CHARACTER_SET_CLIENT */;
/*!40101 SET @OLD_CHARACTER_SET_RESULTS=@@CHARACTER_SET_RESULTS */;
/*!40101 SET @OLD_COLLATION_CONNECTION=@@COLLATION_CONNECTION */;
/*!50503 SET NAMES utf8mb4 */;
/*!40103 SET @OLD_TIME_ZONE=@@TIME_ZONE */;
/*!40103 SET TIME_ZONE='+00:00' */;
/*!40014 SET @OLD_UNIQUE_CHECKS=@@UNIQUE_CHECKS, UNIQUE_CHECKS=0 */;
/*!40014 SET @OLD_FOREIGN_KEY_CHECKS=@@FOREIGN_KEY_CHECKS, FOREIGN_KEY_CHECKS=0 */;
/*!40101 SET @OLD_SQL_MODE=@@SQL_MODE, SQL_MODE='NO_AUTO_VALUE_ON_ZERO' */;
/*!40111 SET @OLD_SQL_NOTES=@@SQL_NOTES, SQL_NOTES=0 */;

--
-- Current Database: `versionsport_db`
--

CREATE DATABASE /*!32312 IF NOT EXISTS*/ `versionsport_db` /*!40100 DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci */ /*!80016 DEFAULT ENCRYPTION='N' */;

USE `versionsport_db`;

--
-- Table structure for table `exercise_images`
--

DROP TABLE IF EXISTS `exercise_images`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `exercise_images` (
  `id` int NOT NULL AUTO_INCREMENT,
  `exercise_type` varchar(20) COLLATE utf8mb4_unicode_ci NOT NULL,
  `image_path` varchar(255) COLLATE utf8mb4_unicode_ci NOT NULL,
  `description` text COLLATE utf8mb4_unicode_ci,
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_exercise_type_images` (`exercise_type`)
) ENGINE=InnoDB AUTO_INCREMENT=4 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Dumping data for table `exercise_images`
--

LOCK TABLES `exercise_images` WRITE;
/*!40000 ALTER TABLE `exercise_images` DISABLE KEYS */;
INSERT INTO `exercise_images` VALUES (1,'squat','images/squat.jpg','深蹲运动示范','2026-03-07 05:17:48'),(2,'pushup','images/pushup.jpg','俯卧撑运动示范','2026-03-07 05:17:48'),(3,'plank','images/plank.jpg','平板支撑运动示范','2026-03-07 05:17:48');
/*!40000 ALTER TABLE `exercise_images` ENABLE KEYS */;
UNLOCK TABLES;

--
-- Table structure for table `exercise_records`
--

DROP TABLE IF EXISTS `exercise_records`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `exercise_records` (
  `id` int NOT NULL AUTO_INCREMENT,
  `user_id` int NOT NULL,
  `exercise_type` varchar(20) COLLATE utf8mb4_unicode_ci NOT NULL,
  `score` decimal(5,2) NOT NULL,
  `count` int NOT NULL,
  `duration` int DEFAULT NULL,
  `video_path` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `image_path` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `feedback` text COLLATE utf8mb4_unicode_ci,
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_exercise_type` (`exercise_type`),
  KEY `idx_user_id` (`user_id`),
  CONSTRAINT `exercise_records_ibfk_1` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`)
) ENGINE=InnoDB AUTO_INCREMENT=23 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Dumping data for table `exercise_records`
--

LOCK TABLES `exercise_records` WRITE;
/*!40000 ALTER TABLE `exercise_records` DISABLE KEYS */;
INSERT INTO `exercise_records` VALUES (2,1,'squat',0.00,0,NULL,'uploads/test.jpg',NULL,'请完整显示身体','2026-03-07 09:05:22'),(3,1,'squat',0.00,0,NULL,'uploads/test.jpg',NULL,'请完整显示身体','2026-03-07 09:07:02'),(4,1,'squat',0.00,0,0,'uploads/test.mp4',NULL,'','2026-03-07 09:07:03'),(5,1,'squat',0.00,0,NULL,'uploads/test.jpg',NULL,'请完整显示身体','2026-03-07 09:07:04'),(6,1,'squat',0.00,0,NULL,'uploads/test.jpg',NULL,'请完整显示身体','2026-03-07 09:07:11'),(7,1,'squat',0.00,0,0,'uploads/test.mp4',NULL,'','2026-03-07 09:07:11'),(8,1,'squat',0.00,0,NULL,'uploads/test.jpg',NULL,'请完整显示身体','2026-03-07 09:07:12'),(9,1,'squat',0.00,0,NULL,'uploads/test.jpg',NULL,'请完整显示身体','2026-03-07 09:14:52'),(10,1,'squat',4.80,0,NULL,NULL,'uploads/dLjnxteFlvb7b2d09d1f6e507ae94a5f6b366f6ead4f.jpg','开始下蹲','2026-03-07 11:11:23'),(11,1,'squat',18.70,0,NULL,NULL,'uploads/tS2N_FeC-gtYb2d09d1f6e507ae94a5f6b366f6ead4f.jpg','开始下蹲','2026-03-07 11:21:23'),(12,1,'squat',18.00,0,NULL,NULL,'uploads/5egevhhWMF52b2d09d1f6e507ae94a5f6b366f6ead4f.jpg','开始下蹲','2026-03-07 11:21:44'),(13,1,'squat',14.80,0,NULL,NULL,'uploads/KL4c22Xx2LHbb2d09d1f6e507ae94a5f6b366f6ead4f.jpg','开始下蹲','2026-03-07 11:27:06'),(14,1,'squat',14.10,0,NULL,NULL,'uploads/1Cbu7UY7JXaQb2d09d1f6e507ae94a5f6b366f6ead4f.jpg','开始下蹲','2026-03-07 11:28:27'),(15,1,'squat',33.75,1,3309,'uploads/8r1Jg0AOGB0G080444d01bfacdc3bb2a4402d98ca575.mp4',NULL,'开始下蹲','2026-03-07 11:33:35'),(16,1,'squat',73.70,1,NULL,NULL,'uploads/aTP_ukhrWGAtb2d09d1f6e507ae94a5f6b366f6ead4f.jpg','注意动作规范','2026-03-07 11:39:18'),(17,1,'squat',41.90,1,3309,'uploads/is7DgqdCha77080444d01bfacdc3bb2a4402d98ca575.mp4',NULL,'开始下蹲','2026-03-07 11:46:21'),(18,1,'squat',41.69,2,3309,'uploads/ENG5AGL-HwpK080444d01bfacdc3bb2a4402d98ca575.mp4',NULL,'开始下蹲','2026-03-07 11:59:53'),(19,1,'squat',4.80,0,NULL,NULL,'uploads/lPdV8tOhr88hb2d09d1f6e507ae94a5f6b366f6ead4f.jpg','开始下蹲','2026-03-07 12:00:09'),(20,1,'squat',18.70,0,NULL,NULL,'uploads/KEZVLgdXiIaNb2d09d1f6e507ae94a5f6b366f6ead4f.jpg','开始下蹲','2026-03-07 12:00:28'),(21,1,'squat',19.20,0,NULL,NULL,'uploads/2yGCm7PfPlEpb2d09d1f6e507ae94a5f6b366f6ead4f.jpg','开始下蹲','2026-03-08 11:49:17'),(22,1,'squat',18.60,0,NULL,NULL,'uploads/g97kd9Jquyzrb2d09d1f6e507ae94a5f6b366f6ead4f.jpg','开始下蹲','2026-03-08 11:49:31');
/*!40000 ALTER TABLE `exercise_records` ENABLE KEYS */;
UNLOCK TABLES;

--
-- Table structure for table `users`
--

DROP TABLE IF EXISTS `users`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `users` (
  `id` int NOT NULL AUTO_INCREMENT,
  `username` varchar(50) COLLATE utf8mb4_unicode_ci NOT NULL,
  `password` varchar(255) COLLATE utf8mb4_unicode_ci NOT NULL,
  `email` varchar(100) COLLATE utf8mb4_unicode_ci NOT NULL,
  `avatar_url` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `username` (`username`),
  UNIQUE KEY `email` (`email`)
) ENGINE=InnoDB AUTO_INCREMENT=2 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Dumping data for table `users`
--

LOCK TABLES `users` WRITE;
/*!40000 ALTER TABLE `users` DISABLE KEYS */;
INSERT INTO `users` VALUES (1,'default_user','password','default@example.com',NULL,'2026-03-07 09:05:19','2026-03-07 09:05:19');
/*!40000 ALTER TABLE `users` ENABLE KEYS */;
UNLOCK TABLES;

--
-- Dumping events for database 'versionsport_db'
--

--
-- Dumping routines for database 'versionsport_db'
--
/*!40103 SET TIME_ZONE=@OLD_TIME_ZONE */;

/*!40101 SET SQL_MODE=@OLD_SQL_MODE */;
/*!40014 SET FOREIGN_KEY_CHECKS=@OLD_FOREIGN_KEY_CHECKS */;
/*!40014 SET UNIQUE_CHECKS=@OLD_UNIQUE_CHECKS */;
/*!40101 SET CHARACTER_SET_CLIENT=@OLD_CHARACTER_SET_CLIENT */;
/*!40101 SET CHARACTER_SET_RESULTS=@OLD_CHARACTER_SET_RESULTS */;
/*!40101 SET COLLATION_CONNECTION=@OLD_COLLATION_CONNECTION */;
/*!40111 SET SQL_NOTES=@OLD_SQL_NOTES */;

-- Dump completed on 2026-03-08 20:27:20
