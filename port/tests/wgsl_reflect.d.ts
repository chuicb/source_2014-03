/**
 * wgsl_reflect 子路徑（wgsl_reflect.module.js）型別墊片：
 * 套件 types 指到主入口、子路徑無相鄰 .d.ts —— 此處只宣告本專案用到的表面。
 */
declare module 'wgsl_reflect/wgsl_reflect.module.js' {
  export interface WgslEntryPoint {
    name: string;
  }
  export interface WgslStructMember {
    name: string;
    offset: number;
    size: number;
  }
  export interface WgslStruct {
    name: string;
    members: WgslStructMember[];
  }
  export class WgslReflect {
    constructor(code: string);
    entry: {
      vertex: WgslEntryPoint[];
      fragment: WgslEntryPoint[];
      compute: WgslEntryPoint[];
    };
    structs: WgslStruct[];
    /** var<uniform>…（本專案僅用 length/name） */
    uniforms: { name: string }[];
    /** texture_*… */
    textures: { name: string }[];
    /** sampler… */
    samplers: { name: string }[];
  }
}
