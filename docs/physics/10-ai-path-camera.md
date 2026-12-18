# 物理 / 玩法 10 — NPC AI / 路徑搜尋 / 攝影機 精讀（doc10）

> 三份合併：`X2NPCAI.{h,cpp}` + `X2GUNPCAI.{h,cpp}`（+ Ally/BattleField 派生）、
> `X2SimplePathFinder.{h,cpp}`、`X2Camera.{h,cpp}` + `KTDXLIB/KTDGCamera.{h,cpp}`。
> 與 `physics/04 §10`（X2NPCAI 基類狀態機）互為補充；state machine 主體見 04。

## 1. 總覽

```
CX2NPCAI（抽象基類，X2NPCAI.h:21）
 ├─ m_PathFinder: CX2SimplePathFinder        ← 每個 AI 一棵（h:135 protected）
 ├─ CX2GUNPCAI（主 AI，X2GUNPCAI.h:3，2,033 行）
 │   ├─ CX2BattleFieldNpcAi（戰場，X2BattleFieldNpcAi.h:191）
 │   └─ （X2GUNPC.cpp:1799 new CX2GUNPCAI / :1896 new CX2BattleFieldNpcAi）
 ├─ CX2AllyNPCAI（傭兵/召喚，X2AllyNPCAI.h:3，new 於 X2GUNPC.cpp:1804）
 └─ CX2PETAI（X2PetAI.cpp，另系）
資料源：unit lua 的 INIT_AI 表 → X2GUNPC.cpp:3027 m_pAI->LoadAIDataFromLUA(m_LuaManager)
輸出：CX2GUNPC::STATE_CHANGE_TYPE 的 SCT_AI_* 訊息（X2GUNPC.h:38-72）
       → 驅動 04 的狀態機（SCT_AI_WAIT/WALK/DASH/JUMP/DOWN/JUMP_DIR/DIR_CHANGE/FLY_*）
```

## 2. CX2NPCAI 基類（X2NPCAI.h 176 行 / cpp 59 行）

- `NPC_AI_TYPE`（h:24-30）：`NAT_NORMAL / NAT_ALLY / NAT_NO_BRAIN / NAT_FIELD`。
- `TARGET_PRIORITY`（h:33-43）：`TP_RANDOM(50% 撞運) / TP_ONLY_ONE /
  TP_HIGH_LEVEL_FIRST / TP_LOW_LEVEL_FIRST / TP_HIGH_HP_FIRST / TP_LOW_HP_FIRST /
  TP_NEAR_FIRST / TP_FAR_FIRST`。
- 成員：`m_PathFinder`（h:135）、`m_bNoBrain`（lua `INIT_AI.NO_BRAIN`，cpp:35-42 ——
  true 時 OnFrameMove 直接 return，只做動畫播放）、`m_bEnabled`（禁用即 ResetTarget）、
  `m_optrTargetGameUnit / m_optrAttackerGameUnit`（**oPtr 觀察指標**，目標死亡/失效自動空）、
  `m_PrevAIMessage`（上一條 AI 訊息，供 DIR_CHANGE 判定）、`m_bIsTargetFront`、`m_bFleeing`
  （逃跑中：TargetUID 仍保留，逃脫距離後清）、計時器族
  （targeting/randomJump/walkRun/dirChange/patrolCooling，h:159-164）。
- `AI_FLY`（開）：`m_bFlyUnit / m_bNowStateFly` + flyMoveUpdate 計時（h:168-173）。
- 虛擬：`OnFrameMove`（純虛）、`LoadAIDataFromLUA`、`Targeting/Moving`（派生覆寫）、
  `RenderStateParam/PatrolLineIndex/PlayLineIndex`（除錯繪製，基類空實現 cpp:44-56）。

## 3. CX2GUNPCAI 主 AI

### 3.1 AIData 結構與 lua 鍵（X2GUNPCAI.h:5-121；LoadAIDataFromLUA cpp:133-408）

```
AIData { TargetData, ChaseMoveData, PatrolMoveData, EscapeMoveData,
         EscapeCondition, FlyMoveData(AI_FLY) }；雙份 m_pMainAIData / m_pSubAIData
         （SetAItoMainAIData/SetAItoSubAIData :2024/:2029 切換，m_pAIData 指向其一）
lua：INIT_AI {
  NO_BRAIN                       （基類讀，X2NPCAI.cpp:39）
  TARGET { MANUAL_TARGETING_FUNC, TARGET_NPC, TARGET_PRIORITY, TARGET_INTERVAL,
           TARGET_HEIGHT_LIMIT(lua 預設 100；C++ TargetData 預設 1000), TARGET_NEAR_RANGE(≤8000 clamp),
           TARGET_RANGE(≤9000), TARGET_LOST_RANGE(≤10000),
           TARGET_SUCCESS_RATE, ATTACK_TARGET_RATE, PRESERVE_LAST_TARGET_RATE }
  CHASE_MOVE { MOVE_SPLIT_RANGE, DEST_GAP, MOVE_GAP, DIR_CHANGE_INTERVAL,
               WALK_INTERVAL, NEAR_WALK_RATE, FAR_WALK_RATE,
               JUMP_INTERVAL, UP_JUMP_RATE, UP_DOWN_RATE, DOWN_JUMP_RATE,
               DOWN_DOWN_RATE, LINE_END_RANGE(預設 LINE_RADIUS×1.5),
               ONLY_THIS_LINE_GROUP }
  ESCAPE_MOVE { MOVE_SPLIT_RANGE, ESCAPE_GAP, WALK/NEAR/FAR_WALK_RATE,
                JUMP_INTERVAL, UP_JUMP/UP_DOWN/DOWN_JUMP/DOWN_DOWN_RATE, LINE_END_RANGE }
  ESCAPE_CONDITION { RATE, MY_HP, ESCAPE_RANGE, FLAG（m_iFlagTrue）}
  PATROL_MOVE { PATROL_BEGIN_RATE, PATROL_RANGE, PATROL_COOL_TIME,
                （+bOnlyThisLineGroup 經 chase 表同名項）}
  FLY_CHASE_MOVE { … }（AI_FLY）
  —— 以下整套再出現一次 = SUB AI 表（cpp:307-400，同 key 灌 m_pSubAIData）
}
TargetData 預設（h:5-31）：targetInterval 0、heightLimit 1000、priority TP_RANDOM
```

### 3.2 OnFrameMove 三分支（cpp:54-132）

```
m_bNoBrain / !m_bEnabled → return
SetMasterUnitData()      → 把 NPC 位置/線/朝向/HP 快取進 AI（:409）
① MANUAL_TARGETING_FUNC 非空：每 targetInterval 用 lua_tinker::call
   (NPC 的 FunctionLuaState, func, g_pKTDXApp, g_pX2Game, npc)（:75-84）→ TargetUpdate
② GroupAI ≠ GAI_CMD_OFF（X2GUNPC.h:173-183：OFF/HOLD/ATTACK_MOVE/FORCED_MOVE/
   SKILL_A-F）：HOLD → GetNearestUserUnitInSpecificRange(pos,0)；其他 →
   GetGroupAITargetGameUnit()（:94-117）→ TargetUpdate
③ 否則：targetNPC ? TargetingNPC() : Targeting()（:119-131）
最後 Moving(fElapsedTime)（:131）
```

### 3.3 Targeting（打玩家，cpp:466-838）與 TargetingNPC（打 NPC，:839-1117）

共通流程（TargetingNPC 為準）：
```
1. 有 attacker 且 RandomFloat(0,100) < attackTargetRate → 轉 flee（清 attacker，:860-862）
2. flee 中：距離² > escapeGap² → 解除 flee + ResetTarget（:878）
3. targetInterval 門檻未到 → 只 TargetUpdate（:892-901）
4. RandomFloat ≥ targetSuccessRate → 本次放棄（EstimateFrameOneshotPercent 先行，:904-911）
5. 舊目標未死且 距離² ≤ lostRange² → 以 preserveLastTargetRate 機率續留，
   否則 ResetTarget（:927-930）
6. ESCAPE_CONDITION：escapeRate% ∧ HP% ∧ flag 檢查 → flee（:1093-1099，EscapeFlagCheck :2004）
7. 依 TARGET_PRIORITY 揀選（switch :999-1055；Targeting 版 :720-785）：
   HIGH/LOW_LEVEL_FIRST、HIGH/LOW_HP_FIRST、NEAR_FIRST、FAR_FIRST、
   RANDOM（50% 或無候選）、ONLY_ONE（m_bTargetedOnlyOne 去重）
8. 視野過濾：targetNearRange（近掃）/ targetRange / targetHeightLimit /
   ScanCloaking（隱形偵測，X2GUNPCAI.h:240-241 成員、:146-150 存取）；TargetUpdate 落實 m_optrTargetGameUnit
```

### 3.4 Moving（cpp:1237-1970）

```
1. patrol 中 → bStayOnCurrLineGroup = patrol 表 ONLY_THIS_LINE_GROUP；
   否則 chase 表 ONLY_THIS_LINE_GROUP 且非 flee/rally 時：當前線組 ≠ 目的線組
   → 棄目標、pivot=當前位置、轉 patrol、發 SCT_AI_WAIT（:1253-1280）
2. lost 且非 rally：patrol 中以 pivot ± patrolRange 漫遊（邊界 nextLine/beforeLine
   <0 且距端點 < LINE_RADIUS 判 bOnEdge，:1332-1368）——出圈或撞邊 →
   冷卻 patrolCoolingTime 後反向（dest = pivot ± 10000 的 x 分量）
3. flee → ESCAPE_MOVE 的 JUMP_INTERVAL/random jump（upJumpRate/upDownRate…，
   :1383-1430）；否則 chase 段同型 random jump（:1434+）與 DIR_CHANGE_INTERVAL
   換向（:1580/:1605/:1672/:1728）
4. 呼叫 PathFinder：
   AI_FLY → m_PathFinder.FollowTargetPathFly（:1521）
   flee    → m_PathFinder.EscapeTargetPath（:1539）
   其他    → m_PathFinder.FollowTargetPath（:1530）
   （參數：m_vPosition, m_iLastTouchLineIndex, vFinalDest, iFinalDestLineIndex,
     m_fMaxJumpUp/Right, pLineMap, destGap, moveGap, footOnLine, stayOnGroup,
     lineEndDetectRange）
5. switch(m_PathFinder.GetMoveState()) → SCT_AI_* 訊息（:1558-1700+）：
   MS_WAIT→SCT_AI_WAIT；MS_LEFT/RIGHT(+FORCE)→SCT_AI_WALK（若面朝反向且上一訊息
   ∈{WAIT,WALK,DASH} 且過 dirChangeInterval → 先發 SCT_AI_DIR_CHANGE）；
   MS_JUMP→SCT_AI_JUMP；MS_DOWN→SCT_AI_DOWN；MS_JUMP_*/DOWN_*→SCT_AI_JUMP_DIR；
   MS_FLY_*→SCT_AI_FLY_*（AI_FLY）
6. WALK_INTERVAL 間隔在 walk/dash 間切換（gate 於 m_PrevAIMessage ∈{SCT_AI_WALK,DASH}，:1851-1856；
   nearWalkRate/farWalkRate 依 moveSplitRange 近/遠分段）
（Ally：X2AllyNPCAI.cpp:588 FollowTargetPath + :615 同型 switch；
   BattleField：FollowTargetPathInBattleField :728 + :736 switch）
```

## 4. CX2SimplePathFinder（X2SimplePathFinder.cpp 2,610 行）

**不是 A\*** —— 是沿 linemap 線段/線組的**貪心狀態機**，每幀吐一個 `MOVESTATE`。

### 4.1 MOVESTATE（h:8-40）
```
MS_WAIT / MS_LEFT / MS_RIGHT / MS_JUMP / MS_DOWN /
MS_FORCE_LEFT / MS_FORCE_RIGHT（強制向，不受朝向限制）/
MS_JUMP_LEFT/RIGHT、MS_DOWN_LEFT/RIGHT（帶方向跳/下）
AI_FLY 另加 MS_FLY_{LEFT,RIGHT}_{FRONT,BACK}[_UP,_DOWN]、MS_FLY_UP/DOWN
輸出：GetMoveState() / GetDestPos() / GetDestLineIndex()
```

### 4.2 六個入口（cpp 行）
| 函式 | 行 | 用途 |
|---|---|---|
| FollowTargetPath | 50-566 | 主追擊（NPC 通用） |
| EscapeTargetPath | 567-759 | 逃跑（bIsRight 決定強制離向） |
| FollowTargetPathFly | 760-1212 | 飛行追擊（AI_FLY） |
| SimpleFollowTargetPath | 1213-1684 | 寵物（SERV_PET_SYSTEM，直接改 vCurrPos） |
| SimpleFollowTargetPathFly | 1685-2114 | 寵物飛行 |
| FollowTargetPathInBattleField | 2115-2610 | 戰場（參數改從 CX2BattleFieldNpcAi 取） |

### 4.3 FollowTargetPath 決策樹（關鍵行均為實測 grep 行號）

```
MAGIC_COLLISION_BOUND = fLineEndDetectRange（:65，線端偵測半徑；
  舊值 LINE_RADIUS×1.5 註解保留）
dest 線型 LT_UNIT_ROAD / LT_JUMP_UP_ABS / LT_JUMP_UP_REL →
  rand()%2 ? MS_FORCE_LEFT : MS_FORCE_RIGHT 直接返回（UNIT_ROAD，:81-90）
空中態（JUMP/DOWN/JUMP_*/DOWN_*）：bFootOnLine → MS_WAIT（:98-104）
地面態（WAIT/LEFT/RIGHT/FORCE_*）：
  取當前線 + 線組（X2OPTIMIZE_LINEMAP_LINEGROUP 下用 LineData.m_lineGroupID，
  否則 GetLineGroupIncludesLineData，:118-125）
  方向：fIsRight = dot(正規化 dirVector, destDir) → bTargetOnRight（:133-141）
  ├─ 同線組：
  │   距離² < destArriveGap² → MS_WAIT（:143-146）
  │   WAIT 且 < moveGap² → 保持（:150-153）
  │   否則 → MS_RIGHT(:157) / MS_LEFT(:161)
  └─ 異線組（bStayOnCurrLineGroup=false 才可跨）：
      fIsUp>0（要往上）→ vJumpPos = pos + up×fMaxJumpUp →
        GetLandPosition(…, LINE_RADIUS, &m_iDestLineDataIndex)（:174）
        **邊界補償**：落點在當前端點 < LINE_RADIUS×1.5 → destLine=-1（:183-194）
        落點線組不同 → MS_JUMP（:223-233）；同組 → MS_WAIT
      fIsUp≤0（要往下）→ pos − up×LINE_RADIUS×1.5 探測（:245）→
        落點更低 → MS_DOWN（:270-285）
      沿線走到端點（nextLine/beforeLine <0 或 bEnable=false 且距端
        < MAGIC_COLLISION_BOUND，:313-336/:434-457）→ 依 dest 方向選
        MS_JUMP_*/FORCE_*（跨線跳 :363-374/:485-495）或撞牆回轉
        （FORCE 反向 :397-404/:518-523）
      無解 → rand FORCE_LEFT/RIGHT（:551）或 MS_WAIT（:560）
```
- EscapeTargetPath 同構（:567-759），差別：無 moveGap 緩衝、依 `bIsRight`
  強制離向、撞端回轉表不同（:642-740 的 MS_JUMP_*/FORCE_* 分支）。
- 呼叫端：X2GUNPCAI.cpp:1521/1530/1539、X2AllyNPCAI.cpp:588、
  X2BattleFieldNpcAi.cpp:728。
- `LINE_RADIUS = 30.0f`（X2GameUnit.h:6）——探測/邊界判定的基礎常數。

## 5. CX2Camera（X2Camera.cpp 3,050 行）+ CKTDGCamera（KTDGCamera.cpp 771 行）

### 5.1 枚舉與資料（X2Camera.h）
```
CAMERA_STATE（h:9-13）：CS_NORMAL / CS_EVENT（Direct/Fixed/FROM_PARTS 路徑設之，
  cpp:612/648/713/1363/2925/2939）
CAMERA_TYPE（h:15-22）：CT_NORMAL_TRACKING / CT_PARTS_LOOK_TRACKING /
  CT_NORMAL_DIRECT / CT_PARTS_LOOK_DIRECT / CT_BONE_ATTACHED
LOOK_TYPE / EYE_TYPE（h:24-40）：LT_/ET_BONE、IMPACT_POINT、WEAPON、UNIT_POSITION
EYE_POS_RELATIVE_UNIT（h:52-56）：EPRU_FOUCS_UNIT / EPRU_MY_UNIT
LineScriptedCameraData（h:61-159）：每軸以 m_fSpeed 線性趨近 final 相對眼位
  （CAMERA_SCRIPTING_TEST，於 NomalTrackingCamera :534-538 叠加）
KEYFRAME_CAMERA：UI 編輯器 msg base 47000（h:162-176）、
  ANGULAR_INTERPOLATION_TYPE = LINEAR/LOOK/FIXED/TRACE（h:178-185）、
  KeyFrameCameraData{eye,lookAt,up,time,AIT,moveVelocity,rotateTime,
    curveLength,vecEyeInterPosition}（h:201-225）、
  WorldCameraData{id,duration,loopStart/End,count,holdView,frames}（h:228-247）
BUBBLE_BOBBLE_TEST：ARCADE_CAMERA_MODE（h:42-50）
```

### 5.2 OnFrameMove（cpp:132-161）與追蹤數學
```
OnFrameMove：
  m_fAngleDegree 以 ±50°/s 趨近 m_fSetAngleDegree（dash 角度過渡，:133-146）
  NPC_TRACKINGCAMERA 計時到期復位（:149-153）
  WorldCameraFrameMove（KEYFRAME_CAMERA，:156）
  m_LineScriptedCameraData.OnFrameMove（:159）
  m_kCamera.UpdateCamera(fElapsedTime)（:161）→ 底層 CKTDGCamera

NomalTrackingCamera（cpp:391-550）—— 主追蹤相機：
  height 補償（DUNGEON/PVP/BATTLE_FIELD）：distance ≤800→100、≤900→200、
    ≤1200→300、否則 400（:413-432）
  lookAt = unitPos + (0,100,0) + dir×lookatDistance（左向取負，:439+）
  eye = unitPos + ( sin(YRotate+angleDegree)×−distance, height,
                    cos(YRotate+angleDegree)×−distance ) + dir×eyeDistance
    左向用 YRotate+180°−angle（右 :481-488、左 :518-525）
  DASH_CAMERA_ANGLE_TEST：m_fAngleDegree 平滑換角 + 鏡像翻轉（:447-465）
  腳本疊加：eye += dir×script.x + (0,script.y,0) + zVec×script.z（CAMERA_SCRIPTING_TEST，:534-538）
  地板夾：eye/lookAt.y ≥ m_fLand + heightCompensation（:545-547）
  → m_kCamera.SetTracking(eye, lookAt, trackingTime, trackingAtTime)（:548）
（Direct 系 :641-741 直接 Point 不追蹤；Square/Field/TField 系 :742-1049
  供廣場；FixedCamera :1050；ManualDirect :1361）
```

### 5.3 PlayLuaCamera（cpp:163-315）—— unit lua 的相機表
```
重載：index（:163）/ 表名 pszTableNameUTF8（:171，如 SUB_CAMERA0/1 —
  X2GUArme_VioletMage.cpp:6842/6850）/ 整段（:207）
key：CAMERA_TYPE（enum，預設 CT_NORMAL_TRACKING）、DISTANCE（預設
  GameOption.GetCameraDistance()）、HEIGHT(200)、ANGLEDEGREE(0)、
  EYEDISTANCE(0)、LOOKATDISTANCE(0)、TRACKINGTIME(0.3)；
  PARTS_LOOK_* 另讀 LOOK_TYPE/POSITION（ParsingLookTypeAndPos :2944）、
  EYE_TYPE/POSITION（ParsingEyeTypeAndPos :3004）、EYE_POS_RELATIVE_UNIT
呼叫例：X2GUUser.cpp:19013/19026/19036（技能相機）；追蹤預設調用遍布
  X2GUUser.cpp:6826-6858、X2GUNPC.cpp:20426
```

### 5.4 WorldCamera（關鍵幀過場，KEYFRAME_CAMERA）
```
資料流：AddWorldCameraData_LUA（:2279）← lua；LoadWorldCamera/ReLoad（:2162/:2153）
  PreProcessOnCurve（:2194，算 curveLength/插值中間點）
StartWorldCamera(id)（:2740）/ EndWorldCamera（:2811）
  呼叫：X2BeginningGame.cpp:644、X2Camera.cpp:1939-1993（編輯器熱鍵 1-7）
WorldCameraFrameMove（:2366-2540+）：
  閘：edit 模式 SPACE 結束、!enable/無播放/無幀 → End；holdView → 暫停
  SetTrackingTime(0)（關底層追蹤，:2407）
  **速度插值**：fNowMoveVelocty = lerp(kf[i].vel, kf[i+1].vel,
    moveDistance/totalDistance)（:2444-2448）→ 累加 moveDistance，
    ≥ 總弧長 → 下一幀 index++（:2468）；時間法備案在註解（:2440）
編輯器 UI：UICustomEventProc（:2838）+ KEYFRAME msg 47000 段、
  Save/DeleteKeyFrame（:1697/:1900）、WorldCameraKeyProcess（:1927）
```

### 5.5 CKTDGCamera 底層（KTDX.h 外的通用相機）
```
SHAKE_TYPE（KTDGCamera.h:8-18）：DECT_INVALID/UP/DOWN/UP_DOWN
  (_NO_RESET)/LEFT/RIGHT/LEFT_RIGHT(_NO_RESET)/RANDOM
SetTracking（cpp:268-296）：m_Track = (target−eye)/Time（**均速逼近**，Time=0 即瞬移）
UpdateCamera（cpp:183-267）：MoveRel(m_Track×dt)、TrackTime 遞減；
  → UpdateCameraShake（def :406）→ UpdateCameraImpact（def :664）→
  UpSideDown 倒置 upvec（時效制）→ D3DXMatrixLookAtLH + SetViewTransform
Shake：ShakeUpDown/ShakeLeftRight（gap,time,timeGap，h:197/203）、
  ShakeRandom（eye/lookAt 各自 count/speed/range 雙 min-max + fixedLookVec，h:205）
Impact：ImpactForward（distance/speed/retrieveAccel/damping/bounceCount，h:209）
  → 沿 lookVec 前後彈跳位移（cos(π×bounce) 衰減，cpp:664-710，ImpactForward def :711+）
相機棧：PushCamera/PopCamera（cpp:297+）
```

### 5.6 震動/衝擊的觸發端
| 來源 | 位置 | 說明 |
|---|---|---|
| EffectSet CAMERA_SHAKEn | X2EffectSet.cpp:1694-1736 | DECT switch → ShakeUpDown/LeftRight/Random（TwoDir gap/time 參數；解析 :2401-2428，見 rendering/03 §10.5） |
| DamageEffect CRASH | X2DamageEffect.cpp:1905-1942（lua `CRASH_TYPE` :4980） | DECT_* → Shake*；RANDOM → ShakeRandom(15, …) |
| DamageManager | X2DamageManager.cpp:286 | `CAMERA_SHAKE_TYPE` → pDamageData |
| 命中回饋 | X2GameUnit.cpp:10946 | ShakeLeftRight |
| 建立點 | X2Game.cpp:1730、X2BeginningGame.cpp:160、X2SquareGame.cpp:80 | `new CX2Camera`；`GetX2Camera()` X2Game.h:460 |
| 音訊聯動 | X2Game.cpp:2724-2729 | DSManager SetListenerData(eye, lookVec, upVec) |

## 6. WebGPU / TS 移植對應

| 現有 | 對應 |
|------|------|
| MOVESTATE 貪心狀態機 + linemap | 保留原樣（資料結構 linemap 已在 physics/03）；NPC 每幀一 query，成本 O(1) |
| oPtr 觀察目標 | `WeakRef`/代碼索引 + generation，死亡即失效 |
| lua INIT_AI 表 | 原樣搬 lua（unit luac 已全反編譯）；clamp 規則照抄（8000/9000/10000） |
| Targeting priority switch | 直譯表驅動（enum→comparator） |
| SCT_AI_* → 狀態機 | 與 physics/04 的狀態機同一套（訊息為唯一耦合面） |
| CKTDGCamera 均速追蹤 | 每幀 eye+=track×dt（或改 damped lerp，觀感差異需 A/B） |
| Shake/Impact | 基於時間的擾動函數疊加在 eye/lookAt（純數學，易移植） |
| WorldCamera 速度插值 | Catmull-Rom/弧長參數化重寫，輸入 lua 關鍵幀不變 |
| PlayLuaCamera | 表結構照搬；LOOK/IMPACT_POINT/WEAPON 解析依 bone 查表（doc assets/03 frame 名） |
