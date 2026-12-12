-- ===========================================================================
-- Elsword 2014-03 rewrite -- SQLite schema (Phase 4 "擇要 migration")
--
-- Source of truth for the original SQL Server design:
--   DataBase/Database2/**/Schema Objects/Tables/dbo.*.table.sql (284 tables)
-- This file migrates the subset the rewrite currently uses.  The server
-- executes the same DDL idempotently at startup (authdb.cpp / unitdb.cpp);
-- this file is the canonical, reviewable copy -- keep them in sync.
--
-- Mapping notes:
--   accounts  <- TWHK auth (P_MUser_SEL_Auth semantics; no .table.sql -- the
--                original account store lived on the Nexon login side)
--   units     <- dbo.Characters / dbo.GUnit (column subset for KUnitInfo)
--   dungeon_clear <- dbo.GDungeonClear (columns verbatim; types narrowed
--                to SQLite; PK (unit_uid, game_mode) per
--                PK_GDungeonClear_1 + FK_GDungeonClear_GUnit usage)
-- ===========================================================================

PRAGMA foreign_keys = ON;

-- --- accounts (Phase 2) ----------------------------------------------------
CREATE TABLE IF NOT EXISTS accounts (
    uid         INTEGER PRIMARY KEY AUTOINCREMENT,
    id          TEXT    NOT NULL UNIQUE,   -- wstrID (UTF-8)
    pw          TEXT    NOT NULL,          -- wstrPassword
    reg_date    TEXT    NOT NULL,          -- wstrRegDate
    auth_level  INTEGER NOT NULL DEFAULT 0,
    hack_type   INTEGER NOT NULL DEFAULT 0 -- cHackingUserType (HUT_NORMAL=0)
);

-- --- units (Phase 3; dbo.Characters subset) --------------------------------
CREATE TABLE IF NOT EXISTS units (
    unit_uid    INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_uid   INTEGER NOT NULL,          -- accounts.uid
    nick        TEXT    NOT NULL UNIQUE,   -- wstrNickName
    unit_class  INTEGER NOT NULL,          -- cUnitClass (UNIT_CLASS id)
    exp         INTEGER NOT NULL DEFAULT 0,-- TOTAL exp (CheckLevelUp walks)
    ed          INTEGER NOT NULL DEFAULT 0,
    win         INTEGER NOT NULL DEFAULT 0,
    lose        INTEGER NOT NULL DEFAULT 0,
    create_date TEXT    NOT NULL,
    last_login  TEXT    NOT NULL,
    map_id      INTEGER NOT NULL DEFAULT 0,-- KLastPositionInfo
    last_line   INTEGER NOT NULL DEFAULT 0,
    last_pos    INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_units_owner ON units(owner_uid);

-- --- dungeon_clear (Phase 4; dbo.GDungeonClear verbatim) -------------------
-- [UnitUID] bigint NOT NULL
-- [GameMode] int NOT NULL
-- [MaxScore] int NOT NULL
-- [MaxTotalRank] tinyint NOT NULL
-- [RegDate] smalldatetime NOT NULL
-- game_mode stores GameMode per original GDungeonClear semantics: base
-- dungeon id + DL_* digit (id%10; DL_NORMAL=0/1/2) and a clear registers
-- every lower difficulty as its own row (GSUserDungeon.cpp fall-through).
-- dbo.GDungeonCode turned out to be only a Code->Name dictionary, so there
-- is no separate code mapping to implement.
CREATE TABLE IF NOT EXISTS dungeon_clear (
    unit_uid       INTEGER NOT NULL,
    game_mode      INTEGER NOT NULL,
    max_score      INTEGER NOT NULL DEFAULT 0,
    max_total_rank INTEGER NOT NULL DEFAULT 0, -- 0 = unranked placeholder
    reg_date       TEXT    NOT NULL,
    PRIMARY KEY (unit_uid, game_mode)
);

-- --- unit_skills / unit_skill_slots / unit_quests / unit_spirit (Phase 8) ---
-- gup_create_unit seeds (DataBase .../dbo.gup_create_unit.proc.sql):
--   GSkill      : class 1 -> 10000, 2 -> 20030, 3 -> 30000, 4 -> 40010, lv1
--                 (the SP has no class 5..9 skill block)
--   GSkillSlot  : Slot01 = the class skill (page 1; no Slot02..04 insert)
--   GQuests     : quest 13 with ClearData0 = 1 (tutorial intro chain)
--   GSpirit     : StartSpirit -- the GResurrectionStoneCnt data row that
--                 carries it is not in this source tree; seeded as
--                 SpiritTable.lua LEVEL * 10 (PORTING.md Phase 8 deviation)
-- SELECT_UNIT reads them back via P_GSkill_New_SEL / P_GQuests_SEL fill
-- (GSGameDBThread.cpp); the rewrite backfills pre-Phase-8 units idempotently
-- at server start (UnitDB::BackfillUnitState).
CREATE TABLE IF NOT EXISTS unit_skills (
    unit_uid INTEGER NOT NULL,
    skill_id INTEGER NOT NULL,
    level    INTEGER NOT NULL DEFAULT 1,
    cs_point INTEGER NOT NULL DEFAULT 0,
    page     INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (unit_uid, skill_id)
);

CREATE TABLE IF NOT EXISTS unit_skill_slots (
    unit_uid INTEGER NOT NULL,
    page     INTEGER NOT NULL DEFAULT 1,
    slot01   INTEGER NOT NULL DEFAULT 0,
    slot02   INTEGER NOT NULL DEFAULT 0,
    slot03   INTEGER NOT NULL DEFAULT 0,
    slot04   INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (unit_uid, page)
);

CREATE TABLE IF NOT EXISTS unit_quests (
    unit_uid INTEGER NOT NULL,
    quest_id INTEGER NOT NULL,
    sub0     INTEGER NOT NULL DEFAULT 0,   -- KSubQuestInstance ClearData 0
    sub1     INTEGER NOT NULL DEFAULT 0,
    sub2     INTEGER NOT NULL DEFAULT 0,
    sub3     INTEGER NOT NULL DEFAULT 0,
    sub4     INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (unit_uid, quest_id)
);

CREATE TABLE IF NOT EXISTS unit_spirit (
    unit_uid INTEGER PRIMARY KEY,
    spirit   INTEGER NOT NULL DEFAULT 0    -- GSpirit row (daily reset target)
);

-- Phase 9: per-unit inventory (GSUserInventory + ERM_GET_ITEM_INSERT; the
-- original splits slot state across ItemUID/Inventory tables -- we keep one
-- flat row per item). item_uid is the global item UID space (client keys
-- inventory maps by it).
CREATE TABLE IF NOT EXISTS unit_items (
    item_uid     INTEGER PRIMARY KEY AUTOINCREMENT,
    unit_uid     INTEGER NOT NULL,
    item_id      INTEGER NOT NULL,
    slot_category INTEGER NOT NULL DEFAULT 0,   -- CXSLInventory SORT_TYPE
    slot_id      INTEGER NOT NULL DEFAULT -1,   -- 0-based per category
    quantity     INTEGER NOT NULL DEFAULT 0,    -- PT_QUANTITY stacks
    endurance    INTEGER NOT NULL DEFAULT 0,    -- PT_ENDURANCE items
    enchant_level INTEGER NOT NULL DEFAULT 0,
    period_type  INTEGER NOT NULL DEFAULT 2,    -- PT_* (XSLItem.h:1019)
    usage_type   INTEGER NOT NULL DEFAULT 10,   -- IT_*  (XSLItem.h:1042)
    item_state   INTEGER NOT NULL DEFAULT 0     -- KItemInfo::ITEM_STATE
);
CREATE INDEX IF NOT EXISTS idx_unit_items_unit
    ON unit_items ( unit_uid, slot_category, slot_id );
