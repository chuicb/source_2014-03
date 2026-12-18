# 資產管線 01 — KOM 封裝格式（KOG GC TEAM MASSFILE V.0.3）

> 對應原始碼：`KTDXLIB/KGCMassFileManager.cpp`（LoadMassFile / GetMemberFile）、
> `KTDXLIB/KTDXCommonFunc.h`（XORCRCDecrypt）、`KTDXLIB/KTDX.h`（巨集開關）。
> 已用真實客戶端資料 **驗證通過**（34 個 KOM、3,973 個檔案，adler32 與解壓後長度 100% 相符）。
> 工具：`tools/kom_extract.py`（本 repo）。

## 1. 檔案結構

```
offset  size  內容
0x00    50    版本字串 "KOG GC TEAM MASSFILE V.0.3."（以 \0 結尾）
0x34     4    UINT  iTotalFileNo   —— 成員檔數
0x38     4    UINT  bCompressed    —— 1 = 有壓縮成員
0x3C     4    UINT  filetime       —— 全檔時間戳彙總
0x40     4    UINT  adler32        —— XML manifest 的 adler32
0x44     4    UINT  headersize     —— XML manifest 位元組數
0x48  hdr    XML manifest（UTF-8，見 §2）
0x48+hdr     成員資料：各檔相鄰排列，每檔長度 = 其 CompressedSize（見 §3）
```

- 讀取程式：`KGCMassFileManager.cpp:110 LoadMassFile`；版本判定 `version = str[23]*10 + str[25]`。
- 成員名稱載入時一律 `MakeUpperCase`（比對不區分大小寫）。

## 2. XML manifest

```xml
<?xml version="1.0"?>
<Files>
  <File Name="Altera_Battle_Air_Ship_s1_linemap.lua"
        Size="4578"            <!-- 解壓後大小 -->
        CompressedSize="1435"   <!-- 磁碟上佔用大小（含加密） -->
        Checksum="fb82d639"     <!-- adler32(磁碟上的原始 bytes)，8 位 hex -->
        FileTime="fb82d639"
        Algorithm="2" />
  ...
</Files>
```

- `Checksum` **是對封裝後（可能已加密）的 bytes 取 adler32**，不是明文 —— 已實測確認
  （`tools/kom_extract.py` 每個成員都驗證此項，全部通過）。

## 3. 成員資料配置

所有成員的資料區從 `72 + headersize` 開始，依 manifest 順序、以各自 `CompressedSize`
相鄰排列（與原始碼 `posRealData = sizeof(MASSFILE_HEADER) + sizeof(MEMBERFILEHEADER)*total`、
`offSet = 72 + headersize − … + cumulative` 的算法等價）。

## 4. Algorithm（每成員）

| 值 | 意義 | 處理 |
|----|------|------|
| 0 | 僅 zlib 壓縮 | `zlib.decompress(blob)`（標準 deflate，wbits=15） |
| 1 | lzma（本資料集未出現） | — |
| 2 | **加密後壓縮**（2014-01-17 起的 unpack-hack 防護） | 先 `XORCRCDecrypt` 再 zlib |

- 參考：社群 uKOM Extractor 對 Algorithm 的註記「0: Nothing / 1: Compressed / 2: Encrypted & Compressed」。
- 本 HK 2014-03-13 資料集實測：**只有 0 與 2**。

## 5. Algorithm 2 解密 = XORCRCDecrypt（已驗證）

對應原始碼 `KTDXLIB/KTDXCommonFunc.h` 的 `XORCRCDecrypt()`（在
`X2OPTIMIZE_ENFORCE_IMPORTANT_DATA_ENCRYPTION` + `X2OPTIMIZE_ENCRYPT_AFTER_COMPRESS`
（`KTDX.h:405,407`，由 `X2OPTIMIZE_APPLY_UNPACK_HACK_PREVENTION`（2014-01-17）打開）下生效，
由 `KTDXApp.h LoadAndDoMemory_ErrorCode` 在載入 lua 時呼叫）。

### 5.1 金鑰

```python
XOR_KEYS = [0xcc3d4ffb, 0x593cdeaf, 0xcf4235de, 0xde34bd78, 0x52b34a75]
          # = XOR_KEY30, XOR_KEY42, XOR_KEY14, XOR_KEY22, XOR_KEY40（KTDXCommonFunc.h:37-47）
XOR_KEY49 = 0x38d2dfa4
key = LE_bytes_of((k ^ XOR_KEY49) for k in XOR_KEYS)   # 20 bytes
```

### 5.2 種子（seed）——決定 CRC 初始狀態與金鑰起點

```python
pref = bytearray()
for ch in filename:                 # 成員名（大小寫不敏感：全部先 tolower）
    lo = ord(ch.lower())
    pref.append(lo & 0xFF)          # 低元組
    if lo >> 8: pref.append(lo >> 8) # 高元組（非 ASCII 才有）
s = CompressedSize                  # ★ 注意：是 CompressedSize，不是 Size
for _ in range(4):
    if s == 0: break                # ★ 最小長度編碼：高位 0 不寫（最多 4 byte）
    pref.append(s & 0xFF); s >>= 8

crc = 0xFFFFFFFF
off = 0
for b in pref:                      # = CRC_32::CalculateWithoutEncrypt
    crc = (crc >> 8) ^ CRC32_TABLE[(crc & 0xFF) ^ b ^ key[off]]
    off = (off + 1) % 20
# CRC32_TABLE 為標準 reflected CRC-32（poly 0xEDB88320），與 CRC_32.h 建表法一致
```

### 5.3 主體解密（金鑰 offset 由 seed 繼續，不重置）

```python
out = bytearray()
for b in blob:                      # = CRC_32::CalculateAndDecrypt（逐 byte）
    ulComp     = (crc & 0xFF) ^ key[off];  off = (off + 1) % 20
    ulStored   = b ^ 0xFF ^ ulComp
    ulEnc      = CRC32_TABLE[ulStored]
    out.append((ulEnc & 0xFF) ^ ulComp)
    crc = (crc >> 8) ^ ((ulEnc & 0xFFFFFF00) | ulStored)
# 解出的 bytes 直接就是 zlib stream → decompress
```

### 5.4 與源碼的差異提醒（除錯心得）

- `KTDXCommonFunc.h XORCRCDecrypt` 的 size 迴圈是 `i < 4 && dwFileSize != 0` —— **最小長度編碼**；
  一開始誤寫成固定 4 bytes 會導致解密失敗（本文件 §5.2 已標註 ★）。
- seed 階段用 `CalculateWithoutEncrypt`（**不**取補碼 `~b`）；解密階段才用
  `CalculateAndDecrypt`（`b ^ 0xFF` 即 `~b`）。兩者公式不同，不可混用。
- 金鑰在 seed 之後**繼續輪轉**（等價於把 20-byte key 左旋 `seed_len % 20`）。

## 6. 驗證結果（2026-12-18）

- 工具：`tools/kom_extract.py`（`python3 tools/kom_extract.py <x.kom> <out_dir>`；
  `--one` 抽單檔）。
- 34 個已下載 KOM（`/tmp/els/data/*.kom`，session 內）→ 3,973 檔全數成功：
  adler32(封裝 bytes) == Checksum、解壓後 len == Size，**0 失敗**。
- 規模：解壓後 82 MB（含 mesh/貼圖/lua/txt…）。

## 7. 已知變體（未來可能遇到）

- **V.0.4 / V.0.5 / V.0.6 / V.1.0**（其他遊戲或後期版本）：QuickBMS 腳本顯示 V.0.4 用
  Blowfish-ECB + SHA1(key)；GC V.1.0 有 XOR XML、Blowfish、AES 等多層 —— 與本資料集
  （V.0.3）無關，不適用本文演算法。
- 社群參考：elitepvpers「uKOM Extractor」、ESEmu/KOMCast（C++，支援 2014 前 KOM
  algo 0&2）、asuralove/Elsword-file-editor（crypto.cpp 為另一組 key 的同型演算法）。
