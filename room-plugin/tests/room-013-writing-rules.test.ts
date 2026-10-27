import {URL} from 'node:url';
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';
import {controllerFixture} from './helpers/controller-fixture.ts';
test('T754 writing rules keep each result agreement within 400 code points and require independent verification',async()=>{
 const f=await controllerFixture();try{const impl=f.service.taskMessage(f.brief,true,f.copy,'implementation',200,'L3').split('## 插件追加的结果约定\n')[1],review=f.service.taskMessage(f.brief,true,f.copy,'review',200,'L3').split('## 插件追加的结果约定\n')[1];assert.ok(Array.from(impl).length<=400);assert.ok(Array.from(review).length<=400);assert.match(impl,/结束本轮.*非零/);assert.match(impl,/写完 DELIVERY.md.*不再/);assert.match(review,/独立重跑/);assert.match(review,/不采信实施方/);assert.match(review,/有没有亲自重跑/);assert.match(review,/不改.*源码/);assert.match(review,/验收对象：L3/);const template=fs.readFileSync(new URL('../templates/roles/controller.md',import.meta.url),'utf8');for(const word of ['目标','范围','禁止碰','证据','验收标准','一次发','期望结果','整体终验','done 前'])assert.ok(template.includes(word),word);}finally{f.cleanup();}
});
