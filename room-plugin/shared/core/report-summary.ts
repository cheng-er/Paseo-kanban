/** A card preview should lead with findings, not a Markdown separator or a bare workflow status. */
export function reportSummary(report:string):string{
  const meaningful=report.split(/\r?\n/).map(line=>line.trim()).filter(line=>{
    const plain=line.replace(/^#{1,6}\s+/,'').replace(/^[*_`]+|[*_`]+$/g,'').trim();
    return !!plain&&!/^[-*_\s]{3,}$/.test(line)&&!/^`{3,}/.test(line)&&!/^(DONE|BLOCKED|IN_PROGRESS|NEEDS_INPUT|完成|已完成|回报|报告|交付说明|DELIVERY|REVIEW)$/i.test(plain);
  });
  return meaningful.slice(0,2).map(line=>{const chars=Array.from(line);return chars.length>180?chars.slice(0,179).join('')+'…':line;}).join('\n');
}
