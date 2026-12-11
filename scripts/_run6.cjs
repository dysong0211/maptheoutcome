require('./test-evidence.cjs');
const fs = require('node:fs');
const { chunkPassages } = require('../src/lib/analysis-sections.ts');
const { generateAI } = require('../src/lib/ai-server.ts');
const DOCS = [
  ['/downloads/Report_B_YFFN_Yemen_SYNTHETIC_TXT.txt','Report_B_YFFN_Yemen'],
  ['/downloads/Report_C_UNAP_Senegal_SYNTHETIC_TXT.txt','Report_C_UNAP_Senegal'],
  ['/downloads/Report_D_RFSF_Niger_SYNTHETIC_TXT.txt','Report_D_RFSF_Niger'],
  ['/downloads/Interview_1_AlNahda_Sudan_SYNTHETIC_TXT.txt','Interview_1_AlNahda'],
  ['/downloads/Interview_2_UNAP_Senegal_SYNTHETIC_TXT.txt','Interview_2_UNAP'],
  ['/downloads/Interview_3_RFSF_Niger_SYNTHETIC_TXT.txt','Interview_3_RFSF'],
];
const QUESTION='Extract the significant outcome evidence, financial context, risks, qualitative insights and missing information from this document.';
const i=Number(process.argv[2]);
const [path,title]=DOCS[i];
(async()=>{
  const text=fs.readFileSync(path,'utf8');
  const source={id:`run-${i}`,title,sourceDate:'2026-09-30',version:1,passages:[{id:`run-${i}-p1`,locator:'Original text · UTF-8',text}]};
  const sections=chunkPassages(source.passages);
  const started=Date.now(); let record;
  try{
    const r=await generateAI({mode:'analyze',question:QUESTION,sources:[{...source,passages:sections[0]}]});
    record={doc:title,chars:text.length,sections:sections.length,ok:true,kept:r.findings.length,rejected:(r.rejected||[]).length,ms:Date.now()-started,titles:r.findings.map(f=>f.title)};
  }catch(e){record={doc:title,chars:text.length,sections:sections.length,ok:false,code:e.code,error:e.message,ms:Date.now()-started};}
  fs.appendFileSync('/tmp/run6.jsonl',JSON.stringify(record)+'\n');
  console.log(JSON.stringify({...record,titles:undefined}));
})();
