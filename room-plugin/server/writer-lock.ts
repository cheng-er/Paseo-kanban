import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

interface Writer { token: string; file: string; seq: number; users: number }
const writers = new Map<string,Writer>();
function alive(pid: unknown): boolean {
  if (!Number.isSafeInteger(pid) || Number(pid) < 1) return true;
  try { process.kill(Number(pid),0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH'; }
}
function key(directory: string): string { return fs.realpathSync.native(directory).toLowerCase(); }
function release(writer: Writer): void {
  try { const holder=JSON.parse(fs.readFileSync(writer.file,'utf8'));if(holder.pid===process.pid && holder.token===writer.token)fs.unlinkSync(writer.file); } catch (error) { if((error as NodeJS.ErrnoException).code!=='ENOENT')process.stderr.write('Room writer lock could not be released; next load must inspect ownership.\n'); }
}
process.once('exit',()=>{for(const writer of writers.values())release(writer);});

/** Exclusive creation is the file lock; a separate exclusive lease serializes stale-owner recovery. */
export function acquireWriter(directory: string, seq: number): { writer: Writer | null; reason: string | null; close(): void } {
  const canonical=key(directory), existing=writers.get(canonical);
  if(existing){existing.users++;let closed=false;return {writer:existing,reason:null,close:()=>{if(!closed){closed=true;closeWriter(canonical,existing);}}};}
  const file=path.join(directory,'.room-writer.lock');
  const token=randomUUID();
  const claim=()=>{const fd=fs.openSync(file,'wx');try{fs.writeFileSync(fd,JSON.stringify({pid:process.pid,token,createdAt:new Date().toISOString()}));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}};
  try {
    try { claim(); } catch (error) {
      if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;
      const prior=fs.readFileSync(file,'utf8'), holder=JSON.parse(prior);
      if(alive(holder.pid))return {writer:null,reason:`另一个进程 PID ${holder.pid} 持有房间写锁`,close:()=>{}};
      // 0.14.3 r3 (W): back to the 0.14.2 single-lease algorithm — two escalating-lease
      // interleaves still produced double writers under fault injection, so leftover leases are
      // no longer auto-reclaimed at all (sponsor ruling 2026-10-13). The lease only records its
      // holder ({pid,token,createdAt}, fsynced like the lock) for the manual-recovery hint below;
      // nobody ever deletes another process's lease.
      const lease=file+'.reclaim';let fd:number;
      try{fd=fs.openSync(lease,'wx');}
      catch(leaseError){
        if((leaseError as NodeJS.ErrnoException).code!=='EEXIST')throw leaseError;
        // A leftover lease means a recovery is in flight or crashed mid-way. Read it only to
        // build the hint — deleting it is a manual action, and the reason becomes the room's
        // read-only text so the user sees exactly what to do.
        let hint:string;
        try {
          const payload=JSON.parse(fs.readFileSync(lease,'utf8')),pid=payload?.pid;
          hint=Number.isSafeInteger(pid)
            ?(alive(pid)
              ?`另一个进程 PID ${pid} 正在恢复房间写锁`
              :`房间写锁恢复中断（PID ${pid} 已退出）。确认没有其他 Paseo 进程在用这个房间后，删除 ${lease} 再重新加载`)
            :`房间写锁恢复租约无法识别持有者。确认没有其他 Paseo 进程在用这个房间后，删除 ${lease} 再重新加载`;
        } catch {hint=`房间写锁恢复租约无法识别持有者。确认没有其他 Paseo 进程在用这个房间后，删除 ${lease} 再重新加载`;}
        return {writer:null,reason:hint,close:()=>{}};
      }
      try {
        fs.writeFileSync(fd,JSON.stringify({pid:process.pid,token,createdAt:new Date().toISOString()}));fs.fsyncSync(fd);
        if(fs.readFileSync(file,'utf8')!==prior || alive(holder.pid))return {writer:null,reason:'写锁持有者发生变化，请重新加载',close:()=>{}};
        fs.unlinkSync(file);claim();
      } finally {fs.closeSync(fd);try{fs.unlinkSync(lease);}catch{/* already gone */}}
    }
    const writer={file,token,seq,users:1};writers.set(canonical,writer);
    let closed=false;return {writer,reason:null,close:()=>{if(!closed){closed=true;closeWriter(canonical,writer);}}};
  } catch(error) { return {writer:null,reason:`无法获取房间写锁：${error instanceof Error?error.message:String(error)}`,close:()=>{}}; }
}
function closeWriter(canonical:string,writer:Writer):void{
  if(writers.get(canonical)!==writer)return;
  if(--writer.users<=0){release(writer);writers.delete(canonical);}
}
export function ownsWriter(writer: Writer | null): boolean {
  if(!writer)return false;
  try {const holder=JSON.parse(fs.readFileSync(writer.file,'utf8'));return holder.pid===process.pid && holder.token===writer.token;}catch{return false;}
}
