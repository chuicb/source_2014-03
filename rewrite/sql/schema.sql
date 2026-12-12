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
