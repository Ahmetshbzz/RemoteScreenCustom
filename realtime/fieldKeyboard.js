// Yazı alanı tahmini ve iOS'un gerçek klavye durumu ayrı tutulur.
export function validFieldRect(r) {
  return Array.isArray(r) && r.length===5 && r.every(Number.isFinite) &&
    [0,1,2,3,4].includes(r[4]) && r[2]>0 && r[3]>0;
}
export function fieldContains(r,p) {
  return !!p && validFieldRect(r) && p.x>=r[0] && p.x<=r[0]+r[2] && p.y>=r[1] && p.y<=r[1]+r[3];
}
export function targetForTouch(fields, point, age) {
  if (age>1800 || age<0 || !Array.isArray(fields)) return null;
  const matches=fields.filter(r=>fieldContains(r,point));
  // Mikrofon ve gerçek sekme/düğme dikdörtgeni, geniş terminal girişinin önündedir.
  const mic=age<1100 && matches.find(r=>r[4]>=3);
  if(mic) return mic;
  if(matches.some(r=>r[4]===0)) return null;
  return matches.filter(r=>r[4]===1 || r[4]===2).sort((a,b)=>a[2]*a[3]-b[2]*b[3])[0]??null;
}
export class AutoKeyboardState {
  constructor(){this.clear();}
  clear(){this.state="idle";this.tap=null;}
  begin(tap){this.state="pending";this.tap=tap;}
  visible(){if(this.state!=="pending") return false;this.state="open";return true;}
  // Native bir negatif cevap yalnız henüz görünmemiş klavye isteğini iptal edebilir.
  reject(tap){return this.tap===tap && this.state==="pending";}
  expire(tap){return this.tap===tap && this.state==="pending";}
}
