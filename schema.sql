-- AA出游记 MySQL 数据库建表脚本（服务启动时也会自动创建）
CREATE DATABASE IF NOT EXISTS `trip_splitter`
  DEFAULT CHARACTER SET utf8mb4
  DEFAULT COLLATE utf8mb4_unicode_ci;

USE `trip_splitter`;

-- 1. 出行行程表
CREATE TABLE IF NOT EXISTS `trips` (
  `id` VARCHAR(64) NOT NULL,
  `name` VARCHAR(100) NOT NULL,
  `invite_code` VARCHAR(16) NOT NULL,
  `created_at` BIGINT NOT NULL,
  `updated_at` BIGINT NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_invite_code` (`invite_code`),
  KEY `idx_updated_at` (`updated_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 2. 出行成员表
CREATE TABLE IF NOT EXISTS `members` (
  `id` VARCHAR(64) NOT NULL,
  `trip_id` VARCHAR(64) NOT NULL,
  `name` VARCHAR(64) NOT NULL,
  `color` VARCHAR(32) NOT NULL,
  `created_at` BIGINT NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_trip_member_name` (`trip_id`, `name`),
  KEY `idx_members_trip` (`trip_id`),
  CONSTRAINT `fk_members_trip`
    FOREIGN KEY (`trip_id`) REFERENCES `trips` (`id`)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. 消费花费表（金额以整数“分”存储，避免浮点误差）
CREATE TABLE IF NOT EXISTS `expenses` (
  `id` VARCHAR(64) NOT NULL,
  `trip_id` VARCHAR(64) NOT NULL,
  `title` VARCHAR(120) NOT NULL,
  `amount_cents` INT NOT NULL,
  `payer_id` VARCHAR(64) NOT NULL,
  `participant_ids` TEXT NOT NULL,
  `category` VARCHAR(32) NOT NULL DEFAULT '其他',
  `expense_date` VARCHAR(16) NOT NULL DEFAULT '',
  `note` VARCHAR(255) NOT NULL DEFAULT '',
  `link` VARCHAR(1024) NOT NULL DEFAULT '',
  `created_at` BIGINT NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_expenses_trip` (`trip_id`),
  KEY `idx_expenses_payer` (`trip_id`, `payer_id`),
  CONSTRAINT `fk_expenses_trip`
    FOREIGN KEY (`trip_id`) REFERENCES `trips` (`id`)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. 转账结清状态表
CREATE TABLE IF NOT EXISTS `settled_transfers` (
  `trip_id` VARCHAR(64) NOT NULL,
  `transfer_key` VARCHAR(160) NOT NULL,
  `settled_at` BIGINT NOT NULL,
  PRIMARY KEY (`trip_id`, `transfer_key`),
  CONSTRAINT `fk_settled_trip`
    FOREIGN KEY (`trip_id`) REFERENCES `trips` (`id`)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
