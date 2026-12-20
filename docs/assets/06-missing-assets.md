# 06 — 缺件資產清單與外部源（A 類留待 recon，2026-12-20）

port 留待清單 A 類（`port/README.md` 文末）的完整實測清單、cpp 等價性證據、
與**已定位但沙箱無法下載**的外部資料源。所有清單可由本機 173 KOM
（`/tmp/els/kom`，全 4.9GB 解壓於 `/tmp/els/extract_all`）重現。

## 1. 缺件計數（本機 173 KOM 全掃實證）

| 類別 | 數量 | 判定 |
|---|---|---|
| XMeshPlayer 引用缺 .X | **34** | `GameMajorXMeshPlayer.txt` 1,298 unique MeshName，basename 對 173 KOM XML 索引 → 1,264 命中、34 缺 |
| 粒子腳本引用缺貼圖 | **50** | 24 檔 `Game*Particle*.txt` 1,006 texture 引用 → 956 命中、50 缺（其中 **6** 異擴展名可救、**44** 全缺） |
| bzip .X 損壞 | **1** | `A_AYR_STEAL_SOUL_SHADOW_E.X` member11 stored-block LEN/NLEN 損（`xfileBin.ts:10`；1,173 → 1,172 可解） |

### 1.1 缺 .X 34 檔（全名）

```
ALD_WIN_Dummy_Motion.X          AT_DashJumpComboXa_Mesh01.X
Add_Stand.X                     Aisha_Stand.X
Ara_Stand.X                     BRUTAL_DEFENDER_BOSS_AttackB_P.X
Blocking_Net2.X                 BossRaid_Gate.X
Bubble_Wait_Out.x               Bubble_Wait_in.X
CDC_AS_AIR_FIRE_EX_ATTACKBOX.X  CHUNG_SHARPSHOOTER_SYNDROME01.X
Chung_Stand.X                   Common_Moon_AC_Model.X
Elsword_Stand.X                 Eve_Stand.X
FB_EI_TRACE_FB05.X              FB_EI_TRACE_FB14.X
FB_EI_TRACE_FB20.X              HA_EBS_Dragon_Slave_Dummy.x
Inviolable_Symbol_Motion01.X    Land_Dimolisher_M06.X
Mobi_Booster_Attack_X_Booster.X Mobi_Booster_Attack_Z_Booster.X
Mobi_Booster_Skill_C_2.X        Mobi_Booster_Skill_C_Start.X
Raven_Stand.X                   Rena_NF_DUMMY01_1.X
Rena_Stand.X                    SA_SGM_SWORD_OF_RELICS_SWORD_EX2.X
SI_SA_ALD_WOLF_SPEAR_Dummy.X    aisha_SA_MornigStar_hit_spark.X
item_Summon_Dummy_Mesh01.X      rena_A_ruin_attackSphere.X
```

近似但不同名（**不可**當 substitute；cpp 同樣 literal 開檔失敗）：
`BossRaid_Gate.Y`（data002 有 .Y 版）、`Mesh_PC_Elsword_Stand.X`（data002）、
`Blocking_Net2.dds`（data048 僅貼圖）。

### 1.2 缺貼圖 50 → 異擴展名可救 6 + 全缺 44

可救（同 basename 異擴展名，data048/data002 有 .dds/.tga；**cpp 亦不解析
擴展名**（`KTDXDeviceManager.cpp` OpenTexture literal upper-match）→ 目前
維持 cpp 等價 skip，僅記錄）：

| 腳本引用 | 實際存在 |
|---|---|
| `Arme_smoke.tga` | `data048/Arme_smoke.dds` |
| `Black_Light.tga` | `data048/Black_Light.dds` |
| `ColorBallGray.tga` | `data048/ColorBallGray.dds` |
| `ColorBallRed.tga` | `data048/ColorBallRed.dds` |
| `GuideArrow02.tga` | `data048/GuideArrow02.dds` |
| `Ran_flame02.tag`（腳本 typo） | `data002/Ran_flame02.tga` |

全缺 44（173 KOM 與 extract_all 全無；含 14 個 `*TalkBox{Left,Right}.tga`
UI 氣泡、6 個 `ADD_STR_*`、3 個 `AURA_*_ACCEL`、3 個
`Mesh_Common_Spher_Hit_Effect*` 等）：

```
ADD_STR_ChaAAk.dds             ADD_STR_KAAng.dds
ADD_STR_KuAAang.dds            ADD_STR_Kwang.dds
ADD_STR_Tuung.dds              ADD_STR_chalssak.dds
AURA_ADDATK_ACCEL.dds          AURA_CRITICAL_ACCEL.dds
AURA_EL_DEFENCE_ACCEL.dds      Ara_shadow_Smoke01.dds
Ara_shadow_Smoke02.DDS         BABY_MAGMANTA_Smoke01.dds
Copy of RVC_SA_DeadlyRaid_spark.dds
Dark_Priest_crevice_P01.tga    Eve_EG_SP1_HornetSting_Piece03.tga
FlameGagerTalkBox{Left,Right}.tga
LightningBoltTalkBox{Left,Right}.tga
MagnumBladeTalkBox{Left,Right}.tga
MegaSlashTalkBox{Left,Right}.tga
Mesh_Common_Spher_Hit_Effect{,_02,_03}.dds
MeteoCallTalkBox{Left,Right}.tga
MultiShotTalkBox{Left,Right}.tga
Pet_HATS_ON_STINKO_ATTACK_C.dds
PhoenixTalkBox{Left,Right}.tga
Poison_Light_spark.dds         RRF_Reckless_Fiste_Spark.tga
SHARPSHOOTER_SYNDROME.Tga      SonicArrowTalkBox{Left,Right}.tga
TimeStopTalkBox{Left,Right}.tga
Wolf_Break.tga                 elsword_active_finalStrike_cross.DDS
snow.dds                       title_bloodAlliance_circle_p01.dds
```

## 2. cpp 等價性（為何「缺」不是 port bug）

- `CKTDXDeviceManager::OpenXMesh`（`KTDXLIB/KTDXDeviceManager.cpp:752`）：
  `MakeUpperCase(deviceID)` → `MassFileManager.IsValidFile(deviceID)` —
  **literal 大寫全名比對，無副檔名/前綴 fallback**；失敗走
  `ADD_RESOURCE_ERROR_LOG`（KEM_ERROR428）回 NULL。
- `OpenTexture`（同檔 `:649`）同構（KEM_ERROR429）。
- 粒子 `CParticleEventSequence::OpenTexture`
  （`KTDGParticleSystem.cpp:5401`）→ `OpenTexture(GetTextureName())` literal。
- → 上表 34 + 50 在 cpp 亦全部開檔失敗；port 懶載入 skip / 白底 fallback
  與 cpp 同語意（`main.ts:1136`）。

## 3. 外部源（已定位；沙箱網路封鎖 release 資產）

**源**：`github.com/greenjim69420-byte/TikTakT` Release **`Helping`** —
**220 assets**：`data001.kom`–`data192.kom`（150→192 段為本機沒有的新
data KOM）、`datai001–027.kom`（本機 23 → 27）、`server_data036.kom`
(23.5MB)、`Item.lua.zip`。此為**異版（較新）完整 KOM 集**，缺件大概率在
data151–192 與異版 data KOM 內。

**manifest**：`pftmclub/erusodo-2026` 倉根 `game_files.txt` —
每檔 name/size/sha256（例 `data001.kom 604074`、`data192.kom 1272831622`）；
原宿主 `pftmclub/TikTakToe-1972-colorized-`（jleeios16 已轉移）的
`game-files` release 已刪，本 fork 為人為備份重傳。原始下載腳本
`download_game_files.ps1`（erusodo 倉）。

**沙箱封鎖（2026-12-20 實測）**：release 資產下載一律 302 →
`release-assets.githubusercontent.com:443` → `SSL_ERROR_SYSCALL`（TCP 通、
SSL 握手被掐；`curl -L` exit35、`gh release download` EOF）。白名單僅
github.com / codeload.github.com / api.github.com — **api 的 asset 端點
`Accept: application/octet-stream` 亦 302 到同 host**。→ 取件需非沙箱
網路（或使用者自備遊戲檔）。

**其他已排查死路**：`forfun5134/els0114` / `pftmclub/els0114_new`（僅
source，11 個 tool-dummy .X、0 .kom）；`pftmclub/Elsword-2014`
（DMCA block 2024-05-31-elsword.md）；`elsword_offline_pftmclub_1403`
（data036/048 兩 KOM — 異版但**無**任一缺件；其 data048=550 筆
`CheckSum=` 證實證見 §4）；`erusodo*` / `els0114_*` / `els-server-collab`
（無缺件資產）；GitHub code search（缺檔名僅命中 script 引用）。

## 4. 工具修正（本 recon 附帶）

- `tools/kom_extract.py` `FILE_RE`：`Checksum=` → `Check[Ss]um=` —
  本機 173 KOM 全 `Checksum=`（data048=547 筆）；異版
  （1403 data048=550 筆、 greenjim 系）全 `CheckSum=` — 不修則
  `parse_kom` `assert len(files)==total` 直接炸（實測 0 vs 550）。
  修後 1403 data048 解析 + `extract_member` 解壓 1520B=real ✓、
  本機 data048 回歸 547 ✓。

## 5. 重現腳本（要 full list 時）

```sh
# 34 缺 .X
python3 - <<'PY'
import re,glob,os,sys; sys.path.insert(0,'tools'); from kom_extract import parse_kom
t=open('port/public/data/xmesh/GameMajorXMeshPlayer.txt',encoding='latin1').read()
want={n.lower() for n in re.findall(r'MeshName\s*=\s*"([^"]+)"',t)}
have=set()
for p in sorted(glob.glob('/tmp/els/kom/*.kom')):
    _,fs,_=parse_kom(p)
    have|={os.path.basename(f['name'].lower()) for f in fs}
print(*sorted(w for w in want if w not in have),sep='\n')
PY
# 50 缺貼圖：python3 tools/build_particle_atlas.py 2>&1 | grep missing
```
