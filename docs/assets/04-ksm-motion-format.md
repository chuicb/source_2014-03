# 資產管線 04 — KSM/KAC 動作模型格式（`Motion_*.x`）

> 來源：`KTDXDeviceXSkinMesh.cpp`（struct :19–80、`LoadKSkinnedMesh` :975、`ReadKSM` :1524）、
> `KTDXAnimationController.cpp`（KAC struct :25–79、`ReadFromMemory` :1452、`_ReadFromMemoryDeserializer` :1549）、
> `KFileSerializer.cpp`（`RetrieveDupString` :615）。
> 解析工具：**`tools/ksm_parse.py`**（本 repo，實測通過）。

## 1. 檔案定位

- 使用者/NPC 的**戰鬥模型+動畫合一檔**，副檔名 `.x` 但 **不是**標準 DirectX X：
  開頭 magic = **`KSM `**（0x204D534B, "KOG Skinned Mesh"），`CKTDXDeviceXSkinMesh::XSkinMeshProxy`
  在 :254 依 magic 分流：`KSM ` → `LoadKSkinnedMesh`，否則走 `D3DXLoadMeshHierarchyFromXInMemory`（標準 X）。
- 版本 `KOGSKINNEDMESH_FORMAT_VERSION = 0x0200`（`KTDXDeviceXSkinMesh.h:24-25`）。
- 所有動畫檔在 `data033.kom`（使用者129檔）與各 NPC 包（`docs/assets/03` §1b 地圖）。
- 載入後還會 `Load_LuaData`（:1365，**開啟 sidecar `<檔名>.xET`**，非檔尾嵌入；見 §8.2）與 `ComputeCollisionData`（:568，
  以 `m_fBoundingRadius > 0` 的 frame 做碰撞球——見 §5 實證）。

## 2. 結構（全部 `#pragma pack(1)`，offset 均為**絕對檔案位移**）

```
KSMHeader (32 B)                      @0
  DWORD magic 'KSM '
  DWORD version 0x200
  DWORD m_dwOffset_AnimationController → KAC blob（檔案尾段）
  vec3  m_vCenter ; float m_fMaxBoundingRadius
  DWORD m_dwNumFrames
  KSMFrame m_aksmFrames[numFrames]    @32
KSMFrame (84 B) × N
  DWORD offName            → 字串（u32 長度 + cp949 bytes，無 NUL；0/0xFFFFFFFF=無名）
  float4x4 m_d3dmTransformationMatrix（64B，frame 局部變換）
  float m_fBoundingRadius  → >0 才是碰撞體（注釋 :19-22：AttackList/碰撞體才用）
  DWORD offMeshContainer   → KSMMeshContainer（0=純骨骼 frame）
  int  iFrameSibling       （-1=無；else frame[idx]，除 root 外恰被引用1次）
  int  iFrameFirstChild    （樹約束在 LoadKSkinnedMesh :1076-1116 驗證）
```

### KSMMeshContainer（56 B，`ReadKSM` :1524 讀取）

```
DWORD offName, m_dwFVF, m_dwOptions, m_dwNumMaterials, offMaterials,
      m_dwNumVertices, offVertices, m_dwNumFaces, offIndices, offAttributes,
      m_dwNumBones, offBones, m_dwNumPaletteEntries, offNextMeshContainer(未用)
KSMMaterial × numMaterials（72 B）：D3DMATERIAL9(68B) + DWORD offTextureFilename → 字串
KSMBone × numBones（76 B）：D3DXMATRIX boneOffset(64) + int iIndex_BoneFrame
      + DWORD m_dwNumInfluences + offInfluences
```

- 頂點 = **原始 FVF 陣列**（`D3DXGetFVFVertexSize`，直接 `CopyMemory` :1639-1661）；
  索引 = WORD 或 DWORD（`m_dwOptions & D3DXMESH_32BIT`，面數×3）。
- 一個 `Motion_*.x` = 一棵 frame 樹，**多個 mesh 按身體部位分掛不同 frame**
  （見 §5：Elsword = Face/Foot/Hair/Hand/Lowbody/Upbody 六片 + 攻擊盒）。

## 3. KAC 動畫控制器 blob（`m_dwOffset_AnimationController` 之後到檔尾）

magic **`KAC `**、version `0x0100`（`KTDXAnimationController.h:4-5`）。

```
KACHeader: DWORD magic, version, m_dwNumAnimationSets, DWORD offSets[numSets]
KACAnimationSet（每 set，20 B + 延伸）:
  DWORD offName  → **相對 AC blob 起點**（不是檔案起點！ReadFromMemory :1486 的 kInMemory_ 基準）
  DWORD type     → EAC_KEYFRAMED=0 / EAC_COMPRESSED=1
  double m_dTicksPerSecond   （實測 4800）
  DWORD  m_dwPlaybackType    （D3DXPLAY_LOOP…）
type=0 時接：DWORD m_dwNumAnimations, DWORD adwSize_Animations[num]
  每個 KACKeyframedAnimation: int iIndex_Frame + DWORD m_dwNumKeys + packed keys
type=1 時接：DWORD m_dwCompressedDataSize + bytes（X2OPTIMIZE_ANIMATION_LOSSY_COMPRESSION 量化）
```

**Packed key**（`KACKey` 陣列 + float 資料區，`_UnpackKeys` :95+）：
`KACKey{ float fTime; BYTE byType; }` 連續 `numKeys` 個，其後 float 串按 `byType` 位元組依序解出：

| bit | 含義 |
|-----|------|
| 0-2 | X/Y/Z **scale** 變更 |
| 3-5 | X/Y/Z **translation** 變更 |
| 6 | **rotation**（quaternion 4 float）變更 |
| 7 | KEYTYPE_NOCHANGE_NOKEY（本 key 無資料） |

未提及的通道維持前一 key 值（scale 初值 1,1,1；trans 0；rot 單位四元數）→ 增量編碼。

## 4. 與遊戲的對接

- 動畫集**名稱 = unit lua 狀態名**：`m_pAC->SetTrackAnimationSet(0, animSetByName)`，
  `ANIMATION_SET_NAME`（X2GUUser.cpp:14228）、`_#ANIMATION_SET_NAME`（同檔 X2GUElsword 1678 等）、
  `ANU.lua` 的 `WAIT_ANIMATION_SET_NAME = "Wait"`（data037）。
- NPC 碰撞/攻擊盒 = **frame 名**：`ATTACK_SPHERE1_Hand01`、`ATTACK_SPHERE2_Hand02`（Motion_Anu.x 實見）、
  `DummyAttackBox_50x50x50`（`LoadUnitMotion` 預載 dummy）。`m_fBoundingRadius>0` 的 frame 進碰撞體清單。
- 狀態→動畫的切換點（ATTACK_TIME 等）見 `docs/physics/05/06`。

## 5. 實測（`tools/ksm_parse.py`，data033/data136）

| 檔 | 大小 | frames | meshes | KAC sets |
|----|------|--------|--------|----------|
| `Motion_Elsword_Common.x` | 1.1MB | 68 | 2 | 16（Wait/LobbyWait×職業/Ride_1） |
| `Motion_Elsword.x` | 4.1MB | 68 | 7 | 90（含 `SI_A_*`/`SP*` 技能、`ESSI_SI_*`） |
| `Motion_Elsword_SwordMan.x` | 11.1MB | 68 | 7 | **170**（ComboZ1-4/X1-3、Dash/Jump/Damage*、Knight/LK/MagicKnight_*、SP1a_ArmageddonBlade…） |
| `Motion_Anu.x` | 1.6MB | 72 | 8 | 28（Wait/Walk/Jump*/Attack_A_*/Damage*/Special_*） |

`Motion_Elsword_SwordMan.x` 的 mesh 分片（每片一組貼圖 = data015/016-020 服裝部件可換）：

```
mesh[2] Elsword_Face   V=98  F=138  → Elsword_head.tga
mesh[3] Elsword_Foot   V=302 F=284  → Elsword_foot.tga, Elsword_downbody.tga
mesh[4] Elsword_Hair   V=154 F=173  → Elsword_hair.tga
mesh[5] Elsword_Hand   V=404 F=524  → Elsword_hand.tga
mesh[6] Elsword_Lowbody V=236 F=220 → Elsword_downbody.tga
mesh[7] Elsword_Upbody V=235 F=332  → Elsword_upbody.tga
mesh[67] (空名)        V=9   F=8    → 攻擊盒 dummy（frame bound>0）
```

## 6. WebGPU 移植對應

| KSM 概念 | 對應 |
|----------|------|
| frame 樹 + TransformationMatrix | joint層級（bone palettes 由 `offBones` 的 offset matrix + `iIndex_BoneFrame` 組裝） |
| FVF 頂點陣列 | 依 `m_dwFVF` 展開 interleaved buffer（位置/法線/UV/blend weight/blend index） |
| KAC keyframed tracks | CPU 關鍵幀插值（scale/translation/rotation 分離、增量還原）→ 產 joint matrix |
| KAC compressed type | blob = D3DX `GetCompressedData` 原生輸出，讀端 `D3DXCreateCompressedAnimationSet` 還原（repo 內有 writer，見 §8.1） |
| mesh 按部位分片 | 服裝換裝 = 換 mesh 子集的貼圖/幾何（對應 data015+ 部件 KOM） |
| AttackBox frames | 骨骼掛點 → 對應 physics 06 的傷害判定框 |

**已兌現（2026-12）**：`port/src/anim/animEval.ts` —— D3DX row-vector 慣例的
`sampleSetLocals`（關鍵幀 lerp/nlerp）→ `evaluateWorld`（local×parentWorld）→
`computePalette`（offsetMatrix×world）→ `skinFrame`（per-bone Σ w·(v×M)）；
真檔 Motion_NPC_RUBEN_ANNE.x 驗證：靜止幀 palette≈I（maxErr<1e-2）、55 幀 bbox 合理，
demo（`port/src/main.ts`，數字鍵 1-5 切換 Wait01/Bye/Talk/Wait02/Wait03）。

## 7. TODO

- [x] `KACCompressedAnimationSet`（type=1）格式 —— writer/reader 均在 repo，見 §8.1。
- [x] `Load_LuaData`（KTDXDeviceXSkinMesh.cpp:1365）—— **非檔尾嵌入**，為 sidecar `.xET`，見 §8.2。
- [x] FVF 位元組布局（54 檔/329 mesh 抽樣全為 0x112），見 §8.3。
- [x] 標準 `.x`（非 KSM）分布 —— 已實測 4 個 KOM 魔數普查，見 §8.4。

## 8. 細讀補完（原待辦）

### 8.1 `KACCompressedAnimationSet`（type=1）—— writer/reader 皆在 repo
```
enum（KTDXAnimationController.cpp:27-28）：EAC_KEYFRAMED=0、EAC_COMPRESSED=1
struct（:73-77）：KACCompressedAnimationSet : KACAnimationSet{offName,type,tps,playback}
                  + DWORD m_dwCompressedDataSize + BYTE m_abCompressedData[]
writer `_WriteToFileSerializer`（:1811-1941，_KSMTOOL 建置）：
  keyframed 路徑（:1816-1888）：ID3DXKeyframedAnimationSet → _OptimizeKeys +
    _PackKeys（KACKey{float m_fTime; BYTE m_byType} :51-55 + float 載荷，
    KACKeyframedAnimation{frameIdx, numKeys, keys[]} :58-63）
  compressed 路徑（:1893-1939）：pCompressed->GetCompressedData(&buf) →
    struct + CopyMemory(m_abCompressedData, buf) —— **blob 即 D3DX 壓縮動畫集
    原生位元組，無自訂量化**（`ID3DXCompressedAnimationSet` = D3DX Bink-style 內部格式）
reader `_ReadFromMemoryDeserializer`（:1737-1790）：
  AccessData(struct) + AccessData(payload, size) → D3DXCreateBuffer →
  D3DXCreateCompressedAnimationSet(name, tps, (D3DXPLAYBACK_TYPE)playback,
    pBuffer, 0, NULL, &set) → RegisterAnimationSet
→ 移植結論：type=1 不需自寫解碼器，直接等價實現 D3DX compressed set 或
  全部轉產 keyframed（writer 端可選 keyframed 分支）。
（抽樣檔全 type=0 —— 見 §5；type=1 檔未實見，但讀寫路徑完整。）
```

### 8.2 `Load_LuaData` —— **sidecar `.xET`，非檔尾嵌入**
```
KTDXDeviceXSkinMesh.cpp:1365-1380：
  XETFileName = m_DeviceID + L"ET"   （Motion_NPC_RUBEN_ANNE.x → …xET）
  m_pXET = DeviceManager::OpenXET(XETFileName)   （載入鏈 :274 proxy.Load_LuaData(0L)）
實測（data013 解壓 249 檔）：13 個 Motion_NPC_*.XET 與同名 .x 成對存在
  （motion_npc_ruben_anne.x/.xet、belder_grail、all_camilla 三對全中）
XET 內容雙格式（同 TET 模式）：
  二進位（KTDXDeviceXET_Preprocessing.h:5-97）：magic 'XET '、version 0x0100、
    KXETFormatHeader{numChangeTexture, numAniData, numAniEventTexChange,
      KXETFormatMultiStage1/2{offBlendTexName, colorOP}} +
    KXETFormatChangeTexture[]{offOrg, offChange} +
    KXETFormatAniData[]{offAniName, fTransitionTime, fAniMaxTime,
      wNum/wIndexAniEventTexChange} +
    KXETFormatAniTexChangeEvent[]{offOrg, offChange, fStart, fEnd} + 字串表
    （offset 欄位法：GetChangeTextureOffset=sizeof(Header) 依次推進 :88-91）
  Lua 源檔：decl g_pXET=XETProxy → DoMemoryNotEncrypt
    （Preprocessing.cpp:142-144/:185-187；proxy API：AddChangeTexture、
      SetMultiTexStage1/2、AddAniData、AddAniDataByFrame、AniData.SetTexChangeEvent
      —— RegisterLuabind :10-27）
用途：換貼圖表（ChangeTextureMap）+ 動畫貼圖切換（NameAniDataMap），
  由 ParticleSystem（KTDGParticleSystem.cpp:5317-5332 m_pChangeTexXET/m_pMultiTexXET/
  m_pAniXET）、SkyDome（:132/140）、XMesh（:1390/1396）等持用 —— 與 doc03 的
  CHANGETEXXET/MULTITEXXET/ANIXET 同族。
（CKTDXDeviceXMesh 同樣 LoadXET → OpenXET，:150/:1390。）
```

### 8.3 FVF 抽樣與逐 bit 布局
```
抽樣（tools/ksm_parse.py，本輪實測）：
  data002：4 個 KSM / 35 mesh containers —— 全 0x112
  data013：44 個 KSM / 288 mesh —— 全 0x112（含 28 骨/20 palette 蒙皮 mesh）
  data021：6 個 KSM / 6 mesh —— 全 0x112
  合計 54 檔、329 mesh，FVF 唯一值 = 0x112
0x112 = D3DFVF_XYZ(0x002) | D3DFVF_NORMAL(0x010) | D3DFVF_TEX1(0x100)
  → D3DXGetFVFVertexSize(0x112) = 12 + 12 + 8 = 32 B/mesh vertex：
    +0  float3 position
    +12 float3 normal
    +24 float2 texcoord0
  loader 嚴格斷言：vertex stride == D3DXGetFVFVertexSize(m_dwFVF)
    （KTDXDeviceXSkinMesh.cpp:1645-1651，不符 → KEM_ERROR264）
  m_dwOptions 只存 D3DXMESH_32BIT（writer :1953 GetOptions() & D3DXMESH_32BIT）
**蒙皮權重不在 FVF/頂點緩衝**：
  KSMBone[]{m_d3dmBoneOffset(64B), m_iIndex_BoneFrame, m_dwNumInfluences,
            m_dwOffset_Influences}（:73-80）
  influences blob = DWORD vertexIndex[numInfluences] + float weight[numInfluences]
    → pSkinInfo->SetBoneInfluence（:1804-1814）
  即 **per-bone 影響清單（骨主序）**，與頂點分離；執行期再由
  D3DXGenerateSkinnedMesh（:2243 註）打包成 BLENDWEIGHT/BLENDINDEX 順序聲明
  （XRenderer.fx VS_SKIN_INPUT：float3 BlendWeights:BLENDWEIGHT +
    float4 BlendIndices:BLENDINDICES，:43-44；UBYTE4 解碼 :143）
```

### 8.4 標準 `.x`（非 KSM）分布 —— 4 KOM 魔數普查
```
分派（KTDXDeviceXSkinMesh.cpp:254-263）：
  *pData == 'KSM ' → LoadKSkinnedMesh（:975 起）
  else            → LoadD3DXSkinnedMesh（:1231）→ D3DXLoadMeshHierarchyFromXInMemory
                    （:1247，標準 D3DX .x 層級模板；失敗訊息含前 4 字元魔數）
魔數實測（kom_extract 全解 + 首 4B 統計）：
  data002（1,171 檔）：xof 645（497 .x + 152 .y）／KSM 4（Effect_* 動作檔）
    → 部件網格 MESH_*、特效 .x/.y = 標準 D3DX（binary `xof 0303bzip0032`）
  data013（249 檔）  ：KSM 44（Motion_NPC_*.x）／xof 6／XET 13
  data016（1,705 檔）：xof 876（Hyper_Mesh_*/服裝部件 .X/.Y）／KSM 0／XET 104
    → 服裝/造型部件 KOM 全為標準 D3DX .x
  data021（35 檔）   ：KSM 6（Mesh_*_Base_SD）／xof 3（Mesh_*_Base_SD.X 同名混裝）
  data033/data136    ：Motion_*.x = KSM（§5 已證）
→ 結論：**KSM 只出現在動作包**（data033/136/013 + data002 的 4 個 Effect_ 檔）；
  網格部件/服裝/特效包（data002/016/021，及 assets/03 所列 data003/004/099 的
  .y）走 LoadD3DXSkinnedMesh —— 移植時兩條 loader 都要備。
```
