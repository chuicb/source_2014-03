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
- 載入後還會 `Load_LuaData`（:1365，檔內嵌 lua 資料）與 `ComputeCollisionData`（:568，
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
| KAC compressed type | 需實作量化解碼（`X2OPTIMIZE_ANIMATION_LOSSY_COMPRESSION`，本 repo 未見寫入端，暫遇不到） |
| mesh 按部位分片 | 服裝換裝 = 換 mesh 子集的貼圖/幾何（對應 data015+ 部件 KOM） |
| AttackBox frames | 骨骼掛點 → 對應 physics 06 的傷害判定框 |

## 7. TODO

- [ ] `KACCompressedAnimationSet`（type=1）量化格式：找 writer（_WriteToFileSerializer :20）
      或實測哪個檔用到（本輪抽樣全為 type=0）。
- [ ] `Load_LuaData`（XSkinMesh.cpp:1365）：檔尾嵌入 lua 的確切位置/格式。
- [ ] FVF 位元組布局逐 bit（`m_dwFVF` 值抽樣 + `D3DXGetFVFVertexSize` 對表）。
- [ ] 標準 `.x`（非 KSM）檔的分布（`LoadD3DXSkinnedMesh` 路徑）——哪些 KOM 用。
