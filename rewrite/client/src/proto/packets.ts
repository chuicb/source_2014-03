// Phase C1 packet structs — exact field order from
// rewrite/server/packets.cpp (SERIALIZE_DEFINE_PUT/GET bodies).
import { makePayload, SerBufferData } from "./serbuffer.js";
import { Reader, Writer } from "./serializer.js";

// ---- EGS_CONNECT_REQ / ACK (event.h) ----
export function connectReq(version: string): SerBufferData {
  return makePayload((w) => w.wstr(version));
}

export interface ConnectAck {
  iOK: number;
  udpPort: number;
  channelID: number;
}
export function readConnectAck(r: Reader): ConnectAck {
  return { iOK: r.i32(), udpPort: r.i32(), channelID: r.i32() };
}

// ---- KAccountOption / KAccountBlockInfo / KAccountInfo (packets.h) ----
export interface KAccountBlockInfo {
  m_wstrEndTime: string;
  m_wstrBlockReason: string;
}

export function readAccountBlockInfo(r: Reader): KAccountBlockInfo {
  return { m_wstrEndTime: r.wstr(), m_wstrBlockReason: r.wstr() };
}

export function writeAccountBlockInfo(w: Writer, v: KAccountBlockInfo): void {
  w.wstr(v.m_wstrEndTime);
  w.wstr(v.m_wstrBlockReason);
}

export function defaultAccountBlockInfo(): KAccountBlockInfo {
  return { m_wstrEndTime: "", m_wstrBlockReason: "" };
}

export interface AccountInfo {
  userUID: bigint;
  id: string;
  name: string;
  authLevel: number;
  internalUser: boolean;
  playGuide: boolean;
  blockEndTime: string;
  blockReason: string;
  isRecommend: boolean;
  isGuestUser: boolean;
  otp: string;
  regDate: string;
  lastLogin: string;
  channelRandomKey: number;
}

function readAccountInfo(r: Reader): AccountInfo {
  return {
    userUID: r.i64(),
    id: r.wstr(),
    name: r.wstr(),
    authLevel: r.i32(),
    internalUser: r.bool(),
    playGuide: r.bool(), // KAccountOption
    blockEndTime: r.wstr(), // KAccountBlockInfo
    blockReason: r.wstr(),
    isRecommend: r.bool(),
    isGuestUser: r.bool(),
    otp: r.wstr(),
    regDate: r.wstr(),
    lastLogin: r.wstr(),
    channelRandomKey: r.i32(),
  };
}

// ---- EGS_VERIFY_ACCOUNT_REQ (KUserAuthenticateReq, TWHK) ----
export function verifyReq(id: string, pw: string): SerBufferData {
  return makePayload((w) => {
    w.bool(false); // m_bDebugAuth
    w.wstr(id);
    w.wstr(pw);
    w.wstr(""); // m_wstrHWID (SERV_OTP_AUTH)
    w.str(""); // m_strMachineID
    w.i32(0); // m_kChannelRandomKey
    for (let i = 0; i < 12; i++) w.i8(0); // m_charServerSN[12]
    w.i32(0); // m_iChannelingCode
    w.bool(false); // m_bManualLogin
  });
}

// ---- EGS_VERIFY_ACCOUNT_ACK ----
export interface VerifyAck {
  iOK: number;
  account: AccountInfo;
  hackingUserType: number;
  adURL: string;
  sex: boolean;
  age: number;
  nexonSN: number;
  clientIP: string;
  channelCode: number;
  channelUserID: string;
}

export function readVerifyAck(r: Reader): VerifyAck {
  return {
    iOK: r.i32(),
    account: readAccountInfo(r),
    hackingUserType: r.i8(),
    adURL: r.wstr(),
    sex: r.bool(),
    age: r.u32(),
    nexonSN: r.u32(),
    clientIP: r.wstr(),
    channelCode: r.u8(),
    channelUserID: r.wstr(),
  };
}

// ---- generic empty-payload request helper ----
export function emptyReq(): SerBufferData {
  return makePayload(() => {});
}

export function writer(): Writer {
  return new Writer();
}
