-- AI 出游管家 MySQL 数据库表结构（服务启动时自动创建与平滑迁移）
CREATE DATABASE IF NOT EXISTS `trip_splitter`
  DEFAULT CHARACTER SET utf8mb4
  DEFAULT COLLATE utf8mb4_unicode_ci;

USE `trip_splitter`;

-- 1. 出游团（项目）表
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

-- 2. 出游团成员表
CREATE TABLE IF NOT EXISTS `members` (
  `id` VARCHAR(64) NOT NULL,
  `trip_id` VARCHAR(64) NOT NULL,
  `name` VARCHAR(64) NOT NULL,
  `color` VARCHAR(32) NOT NULL,
  `avatar` MEDIUMTEXT,
  `is_admin` TINYINT(1) NOT NULL DEFAULT 0,
  `created_at` BIGINT NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_trip_member_name` (`trip_id`, `name`),
  KEY `idx_members_trip` (`trip_id`),
  CONSTRAINT `fk_members_trip`
    FOREIGN KEY (`trip_id`) REFERENCES `trips` (`id`)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. 消费花费表（金额以整数“分”存储）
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

-- 5. 群聊消息表
CREATE TABLE IF NOT EXISTS `messages` (
  `id` VARCHAR(64) NOT NULL,
  `trip_id` VARCHAR(64) NOT NULL,
  `sender_type` VARCHAR(16) NOT NULL,
  `member_id` VARCHAR(64) NOT NULL DEFAULT '',
  `sender_name` VARCHAR(64) NOT NULL,
  `sender_color` VARCHAR(32) NOT NULL DEFAULT '#2563eb',
  `sender_avatar` MEDIUMTEXT,
  `content` MEDIUMTEXT NOT NULL,
  `meta_json` MEDIUMTEXT,
  `created_at` BIGINT NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_messages_trip_time` (`trip_id`, `created_at`),
  CONSTRAINT `fk_messages_trip`
    FOREIGN KEY (`trip_id`) REFERENCES `trips` (`id`)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 6. 项目连续任务上下文（行程攻略 + 长对话压缩摘要）
CREATE TABLE IF NOT EXISTS `trip_context` (
  `trip_id` VARCHAR(64) NOT NULL,
  `itinerary_md` MEDIUMTEXT,
  `conversation_summary` MEDIUMTEXT,
  `last_summarized_at` BIGINT NOT NULL DEFAULT 0,
  `updated_at` BIGINT NOT NULL,
  PRIMARY KEY (`trip_id`),
  CONSTRAINT `fk_context_trip`
    FOREIGN KEY (`trip_id`) REFERENCES `trips` (`id`)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 7. AI 管家配置表（scope='global' 为全局默认，或指定具体 trip_id 覆盖）
CREATE TABLE IF NOT EXISTS `ai_configs` (
  `scope` VARCHAR(64) NOT NULL,
  `bot_name` VARCHAR(64) NOT NULL DEFAULT 'AI出游管家',
  `provider` VARCHAR(32) NOT NULL DEFAULT 'deepseek',
  `base_url` VARCHAR(255) NOT NULL DEFAULT 'https://api.deepseek.com/v1',
  `api_key` VARCHAR(255) NOT NULL DEFAULT '',
  `model` VARCHAR(100) NOT NULL DEFAULT 'deepseek-chat',
  `system_prompt` TEXT,
  `search_provider` VARCHAR(32) NOT NULL DEFAULT 'builtin',
  `search_api_key` VARCHAR(255) NOT NULL DEFAULT '',
  `temperature` DECIMAL(3,2) NOT NULL DEFAULT 0.70,
  `updated_at` BIGINT NOT NULL,
  PRIMARY KEY (`scope`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
