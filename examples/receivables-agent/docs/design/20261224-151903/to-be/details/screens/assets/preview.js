/* Offline scene previews only. No storage or network requests. */
'use strict';
(() => {
const $ = (s) => document.querySelector(s);
const content = $('#content'), selector = $('#scene');
const list = document.body.dataset.page === 'list';
const params = new URLSearchParams(location.search);
const scenes = list ? {
  complete:'메일·후속 조치', followups:'이전 조사의 미결 일정', balances:'잔액만', evidence:'반품·계약 대조',
  start:'첫 조사', loading:'이전 조사 불러오기', running:'조사 진행 중',
  empty:'조사 대상 없음', filtered:'검색 결과 없음', partial:'일부 조회 실패',
  failed:'전체 조회 실패', offline:'Codex 연결 오류', disconnected:'결과 조회 끊김',
  cancelled:'조사 중단', denied:'접근 거부', readonly:'조회자 화면'
} : {
  return:'대한상사 · 반품', discount:'미래유통 · 할인 조건', unknown:'행복식품 · 근거 부족',
  promise:'우리산업 · 입금 약속', conflict:'서로 다른 증빙', readonly:'조회자 화면',
  loading:'상세 불러오기', error:'상세 조회 실패', denied:'접근 거부', missing:'없는 조사 건',
  review:'내부 확인 검토', draft:'초안 검토', schedule:'일정 검토', reject:'반려 사유 입력',
  invalid:'입력 오류', saving:'저장 중', uncertain:'저장 결과 확인 중', stale:'자료 변경',
  confirmed:'확인 기록 저장', saved:'초안 저장', rejected:'제안 반려', scheduled:'일정 등록',
  due:'입금 확인 가능', outstanding:'일부 입금', paid:'정산 확인', overpaid:'초과 입금', checkerror:'재확인 실패'
};
selector.innerHTML=Object.entries(scenes).map(([k,v])=>`<option value="${k}">${v}</option>`).join('');
const iconPaths = {
  check:'M5 12l4 4L19 6', info:'M12 8h.01M12 12v4 M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0',
  play:'M6 4l13 8-13 8z', arrow:'M5 12h14m-6-6 6 6-6 6', next:'M9 6l6 6-6 6',
  back:'M19 12H5m6 6-6-6 6-6', down:'M6 9l6 6 6-6', close:'M6 6l12 12M18 6 6 18',
  search:'M18 18l4 4M19 10.5a8.5 8.5 0 1 1-17 0 8.5 8.5 0 1 1 17 0',
  clock:'M12 7v5l3 2M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0',
  bill:'M6 3h8l4 4v14H6zM14 3v5h4M9 12h6M9 16h5',
  mail:'M3 5h18v14H3zM3 5l9 7 9-7', wallet:'M20 9V6H5a2 2 0 0 1 0-4h12v4M3 4v14a2 2 0 0 0 2 2h15v-5M21 10h-5a2.5 2.5 0 0 0 0 5h5z',
  undo:'M8 5l-5 5 5 5M3 10h11a5 5 0 0 1 0 10h-2',
  calendar:'M4 5h16v16H4zM8 3v4m8-4v4M4 10h16M8 14h2m4 0h2m-8 3h2',
  analysis:'M12 2l2.6 7.4L22 12l-7.4 2.6L12 22l-2.6-7.4L2 12l7.4-2.6z',
  compare:'M9 5h12M3 5h1m5 7h12M3 12h1m5 7h12M3 19h1'
};
const icon=(key,size=17)=>`<svg width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="${iconPaths[key]}"/></svg>`;
const spin='<i class="spinner" aria-hidden="true"></i>';
const esc=(s)=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=n=>n.toLocaleString('ko-KR');
const tag=(text,color='',ic='')=>`<span class="tag ${color}">${ic?icon(ic,14):''}${text}</span>`;
const button=(name,target,variant='',ic='')=>`<button type="button" class="btn ${variant}" data-go="${target}">${ic?icon(ic,16):''}${name}</button>`;
const message=(title,desc,variant='',action='',ic='info')=>`<div class="notice ${variant}" role="status">${ic==='spin'?spin:icon(ic,20)}<div><h3>${title}</h3>${desc}</div>${action}</div>`;
const blank=(title,desc,action='',ic='info',style='card')=>`<section class="empty ${style}"><div class="disc">${ic==='spin'?spin:icon(ic,26)}</div><h2>${title}</h2><p>${desc}</p>${action}</section>`;
const customers=[
 {id:'I-101',name:'대한상사',initial:'대',state:'return',due:15,price:1000000,paid:900000,color:'',cause:'반품 승인',next:'정산 반영 확인',act:'review',caption:'반품 승인액이 차액과 같아요',explain:'반품 100,000원이 승인됐습니다. 장부에 반영된 조정은 0원이라 청구서에는 아직 100,000원이 남아 있습니다.',todo:'정산 담당자에게 반품 승인 건이 장부에 반영됐는지 확인하세요.',note:'반품 승인 R-11의 장부 반영 여부를 확인합니다.',refs:['I-101','P-11','R-11']},
 {id:'I-102',name:'미래유통',initial:'미',state:'discount',due:18,price:2000000,paid:1800000,color:'blue',cause:'조건부 할인',next:'할인 조건 검토',act:'review',caption:'분기 구매 수량을 확인해야 해요',explain:'계약서의 할인율 10%를 적용하면 차액 200,000원과 일치합니다. 분기 구매 실적 자료가 없어 조건 충족 여부는 확인되지 않았습니다.',todo:'이번 분기 구매량이 1,000개 이상인지 담당자에게 확인하세요.',note:'분기 구매 수량과 계약 C-22의 할인 조건 충족 여부를 확인합니다.',refs:['I-102','P-22','C-22']},
 {id:'I-103',name:'행복식품',initial:'행',state:'unknown',due:20,price:3000000,paid:2700000,color:'amber',cause:'원인 미확인',next:'확인 요청 초안',act:'draft',caption:'차액을 설명할 증빙이 없어요',explain:'반품, 계약, 관련 메일을 모두 조회했습니다. 입금된 2,700,000원과 청구액 사이의 차이 300,000원에 대한 설명은 찾지 못했습니다.',todo:'거래처가 정산 근거를 알려 줄 수 있도록 차액만 명시해 문의하세요.',refs:['I-103','P-33']},
 {id:'I-104',name:'우리산업',initial:'우',state:'promise',due:22,price:4000000,paid:0,color:'purple',cause:'입금 약속',next:'12월 30일 재확인',act:'schedule',caption:'12월 29일에 입금할 예정이에요',explain:'거래처가 12월 29일에 4,000,000원을 입금하겠다고 알려 왔습니다. 기준일까지 이 청구서에 배정된 입금은 없습니다.',todo:'약속 다음 날인 12월 30일 오전 9시에 입금 여부를 다시 확인하세요.',refs:['I-104','M-44']}
];
const conflict={...customers[0],state:'conflict',cause:'증빙 충돌',color:'amber',caption:'반품 승인과 메일의 설명이 달라요',explain:'승인 내역에는 반품으로 기록돼 있지만 새 메일은 같은 차액을 할인이라고 설명합니다. 어느 쪽도 장부에 반영되지 않았습니다.',todo:'반품 담당자에게 R-11의 효력과 메일 M-15의 근거를 함께 확인하세요.',note:'R-11과 M-15의 설명이 다른 이유를 확인합니다.',refs:['I-101','R-11','M-15']};
const identity=c=>`<span class="symbol ${c.color}">${c.initial}</span>`;
const number=(label,n)=>`<div><dt>${label}</dt><dd>${fmt(n)}<span>원</span></dd></div>`;
const mapState={confirmed:'return',saved:'unknown',rejected:'unknown',scheduled:'promise',outstanding:'promise',overpaid:'promise',paid:'promise'};
const recordLabel={confirmed:'확인 기록 저장',saved:'초안 저장',rejected:'제안 반려',scheduled:'일정 등록',outstanding:'잔액 재확인',overpaid:'초과 입금',paid:'정산 확인'};
let scene, timer, inspect, stash={}, nextScene='';
let currentStage='complete';
let previousSchedule=location.hash==='#followups'||params.get('record')==='scheduled';
const go=(key)=>{
  if(!Object.hasOwn(scenes,key))return;
  if(location.hash==='#'+key)render();
  else location.hash=key;
};
function later(key,ms=1700){
  clearTimeout(timer);
  timer=setTimeout(()=>{if(document.querySelector('dialog[open]'))document.querySelector('dialog[open]').close();go(key)},ms);
}
function hasOpenSchedule(s) {
  return (previousSchedule||s==='followups')&&!['denied','readonly','loading','start','disconnected'].includes(s);
}
function overview(s) {
  if (s==='loading') return blank('조사 내역을 불러오고 있습니다','최근 조회한 기준일과 처리 상태를 확인합니다.','','spin');
  if (s==='denied') return blank('조회 권한이 없습니다','담당자에게 접근 권한을 요청한 뒤 다시 확인하세요.',button('권한 다시 확인','denied'));
  if (s==='disconnected') return blank('조사 결과를 불러오지 못했습니다','조사는 서버에서 계속됩니다. 같은 조사 내역을 다시 불러오세요.',button('결과 다시 조회','complete'));
  const flags={running:'조사 중',partial:'일부 실패',failed:'조사 실패',cancelled:'중단됨',start:'새 조사',empty:'조사 완료',offline:'연결 확인 필요'};
  const code=s==='running'?'blue':s==='failed'?'red':['cancelled','start'].includes(s)?'slate':['offline','partial'].includes(s)?'amber':'';
  currentStage=['balances','evidence'].includes(s)?s:s==='running'?currentStage:'complete';
  const date=s==='empty'?14:24;
  const select=(key,label)=>`<option value="${key}" ${key===currentStage?'selected':''}>${label}</option>`;
  const readonly=s==='readonly';
  const controls=readonly?'':`<form class="controls" id="runForm">
    <label>기준일<select name="date" ${s==='running'?'disabled':''}><option value="24">2026. 12. 24</option><option value="14" ${date===14?'selected':''}>2026. 12. 14</option></select></label>
    <label>조사 단계<select name="stage" ${s==='running'?'disabled':''}>${select('balances','1. 잔액만') }${select('evidence','2. 반품·계약 대조')}${select('complete','3. 메일·후속 조치')}</select></label>
    ${s==='running'?button('조사 중단','cancelled','secondary'):'<button type="submit" class="btn">'+icon('play',15)+'조사 시작</button>'}</form>`;
  const top=`<div class="heading"><div><div class="line"><h1>미수금 조사</h1>${tag(flags[s]||'조사 완료','pill '+code,flags[s]?'':'check')}</div><p>${s==='start'?'이번 달 미수금을 조사하고 거래처별 처리 방법을 알아보세요.':'2026년 12월 1일 – '+date+'일 납기 기준 · 원화'}</p></div>${controls}</div>`;
  const followups=hasOpenSchedule(s)?message('이전 조사의 미결 일정 1건','우리산업 · I-104 · 12월 30일 오전 9시 입금 확인','green','<a href="case-review.html?from=followups#scheduled" class="btn secondary small">일정 열기</a>','calendar'):'';
  if(s==='start')return top+blank('첫 조사를 시작하세요','기준일과 조사 단계를 골라 주세요. 잔액 조회부터 후속 조치 제안까지 세 단계로 살펴볼 수 있습니다.','','compare');
  if(s==='empty')return top+followups+blank('기한이 도래한 미수금이 없습니다','12월 14일까지 납기가 도래한 청구서는 0건입니다. 기준일을 바꿔 다시 조사할 수 있습니다.','','check');
  const totals=`<section class="card summary" aria-label="조사 시점의 미수금">
    <div class="total"><div class="labelrow">${icon('wallet',18)}장부 미수금</div><strong>4,600,000<span>원</span></strong><p>청구서 <b>4건</b> · 전체 청구액의 <b>46%</b></p></div>
    <div class="breakdown"><dl class="numbers">${number('총 청구액',10000000)}${number('입금 배정액',5400000)}${number('반영 조정액',0)}</dl>
    <div class="rail" aria-hidden="true"><i></i><i></i></div><div class="legend"><span>입금 54%</span><span>미수금 46%</span></div></div></section>`;
  const hints={
    partial:message('행복식품의 메일을 조회하지 못했습니다','3건의 결과를 보존했습니다. 실패한 1건만 다시 조사할 수 있습니다.','amber',button('1건 재시도','retry','secondary small')),
    failed:message('4건의 조사를 마치지 못했습니다','도구 연결을 확인한 뒤 다시 시도해 주세요. 장부 잔액은 정상적으로 계산됐습니다.','red',button('4건 재시도','retry','secondary small')),
    offline:message('Codex 연결을 확인해 주세요','서버 설정과 도구 등록 상태를 확인하세요. 지금은 잔액만 조회할 수 있습니다.','amber',button('잔액만 보기','balances','secondary small')),
    running:message('자료를 대조하고 있습니다',nextScene==='retry'?'3 / 4건 완료 · 행복식품 다시 조회 중':'2 / 4건 완료 · 청구서별 증빙 확인 중','', '', 'spin'),
    cancelled:message('조사를 중단했습니다','완료한 두 건을 보존했습니다. 검토를 진행하려면 새 조사를 시작하세요.','amber'),
    balances:message('장부에서 청구와 입금을 대조했습니다','다음 단계에서 반품과 할인 조건을 조사할 수 있습니다.','green'),
    evidence:message('반품과 계약에서 두 가지 단서를 찾았습니다','메일까지 확인하면 나머지 두 건에 대한 후속 조치를 검토할 수 있습니다.','green'),
    readonly:message('조회 전용으로 열었습니다','증빙을 확인할 수 있습니다. 조사 실행과 결정 저장은 담당자에게 요청하세요.','')
  };
  return top+totals+followups+(hints[s]||'')+`<section class="card list-card">
    <div class="query"><h2>거래처별 조사 결과 <span id="count" class="count">4건</span></h2>
    <label class="search">${icon('search',16)}<input id="filter" type="search" placeholder="거래처 또는 청구서 검색" aria-label="거래처 또는 청구서 검색" value="${s==='filtered'?'가상무역':''}"></label></div>
    <div id="rows"></div></section>
    <p class="helper">${icon('info',15)}반품 승인, 조건부 할인, 입금 약속은 장부에 반영되기 전까지 미수금에 포함됩니다.</p>`;
}

function rows(s) {
  const q=$('#filter').value.trim().toLowerCase();
  const filtered=customers.filter(c=>(c.id+c.name).toLowerCase().includes(q));
  $('#count').textContent=filtered.length+'건';
  if(!filtered.length){
    $('#rows').innerHTML=blank('일치하는 거래처가 없습니다','검색어를 지우면 모든 조사 건이 보입니다.',button('검색 초기화','clear','secondary small'),'search','');
    return;
  }
  const tr=filtered.map(c=>{
    const n=customers.indexOf(c);
    let cause=c.cause,next=c.next,color=c.color,href='case-review.html?from='+s+'#'+c.state;
    if(s==='balances'||s==='offline'||(s==='running'&&currentStage==='balances')){cause='조사 전';color='slate';next='반품·계약 대조 필요';href=''}
    if(s==='evidence'&&n>1){cause='단서 없음';color='slate';next='메일 확인 필요';href=''}
    if((s==='partial'&&n===2)||s==='failed'){cause='조회 실패';color='red';next='재시도 필요';href=''}
    if(s==='running'||s==='cancelled'){
      href='';
      if(n>1&&!(nextScene==='retry'&&n===3)){cause=s==='cancelled'?'중단':'조사 중';next='—';color='slate'}
      else next='검토 대기';
    }
    if(hasOpenSchedule(s)&&n===3&&['complete','partial','followups'].includes(s)){next='일정 등록';href='case-review.html?from=followups#scheduled'}
    const record=params.get('record');
    if(s==='complete'&&Object.hasOwn(mapState,record)&&c.state===(['return','discount','unknown','promise'].includes(params.get('target'))?params.get('target'):mapState[record])) {
      next=recordLabel[record];href='case-review.html?target='+c.state+'#'+record;
    }
    const name=href?`<a href="${href}" aria-label="${c.name} 조사 내역">${c.name}</a>`:c.name;
    return `<tr><td><div class="identity">${identity(c)}<div>${name}<small>${c.id} · 12.${c.due} 납기</small></div></div></td>
    <td class="num" data-label="청구액">${fmt(c.price)}</td><td class="num" data-label="입금액">${fmt(c.paid)}</td>
    <td class="num debt" data-label="미수금">${fmt(c.price-c.paid)}</td><td class="cause">${tag(cause,color)}</td>
    <td class="next"><div class="last">${next}${href?icon('next',16):''}</div></td></tr>`;
  }).join('');
  $('#rows').innerHTML=`<table><caption class="sr">원 단위 미수금과 조사 결과</caption><thead><tr><th>거래처</th><th class="num">청구액</th><th class="num">입금액</th><th class="num">미수금</th><th>원인 후보</th><th>다음 행동</th></tr></thead><tbody>${tr}</tbody></table>`;
}
const from=['partial','evidence','readonly','complete','filtered','followups'].includes(params.get('from'))?params.get('from'):'complete';
const baseCases=[...customers,conflict];
const defaultCase=s=>{
  const exact=baseCases.find(c=>c.state===s);
  if(exact)return exact;
  if(['review','confirmed','readonly','stale'].includes(s))return customers[0];
  if(['schedule','scheduled','due','outstanding','paid','overpaid','checkerror'].includes(s))return customers[3];
  return customers[2];
};
const toList=(s,c)=>{
  const saved=Object.hasOwn(recordLabel,s)&&c&&c.state!=='conflict';
  const query=saved?'?record='+s+'&target='+c.state:'';
  return 'investigations.html'+query+'#'+(s==='scheduled'?'followups':saved?'complete':from);
};
function facts(c){
  const n=customers.findIndex(x=>x.id===c.id);
  const payment=['P-11','P-22','P-33',''][n];
  const all=[
    ['bill','청구서',c.id,`12월 ${n+1}일 청구 · 12월 ${c.due}일 납기`,`청구액 ${fmt(c.price)}원 · 반영 조정액 0원`],
    ['wallet','입금 배정',payment,c.paid?`12월 ${[14,17,19][n]}일에 ${fmt(c.paid)}원이 배정됐습니다.`:'기준일까지 배정된 입금이 없습니다.','2026. 12. 24 기준'],
    ['undo','반품 내역',n===0?'R-11':'',n===0?'반품 100,000원 승인':'이 청구서에 연결된 반품 내역이 없습니다.',n===0?'2026. 12. 12 · 장부 반영 이력 없음':'조회 완료'],
    ['bill','계약 조항',n===1?'C-22':'',n===1?'분기 1,000개 이상 구매 시 10% 할인':'이 청구서에 적용할 계약 조항이 없습니다.',n===1?'유효 기간 2026. 12. 31까지 · 실적 미확인':'조회 완료']
  ];
  if(from!=='evidence'||c.state==='conflict'){
    const id=n===3?'M-44':c.state==='conflict'?'M-15':'';
    all.push(['mail','관련 메일',id,id==='M-44'?'“12월 29일에 400만 원 입금하겠습니다.”':id?'“10만 원은 이번에 할인으로 정산했습니다.”':'관련 메일을 찾지 못했습니다.',id?'2026. 12. 23 수신 · 발췌':'조회 완료']);
  }
  return `<section class="card panel"><div class="panelhead"><h2>대조한 자료</h2><small>조회 완료 ${all.length} / ${all.length}</small></div>`+all.map(([ic,label,id,txt,date],idx)=>
    `<details data-ref="${id||'empty'+idx}" ${(idx===1&&(n===2||n===3))||idx>=2&&id?'open':''}><summary>${icon(ic,18)}<span>${label}</span><span class="mono ${id?'':'empty-id'}">${id||'0건'}</span>${icon('down',16)}</summary><div class="fact"><p>${txt}</p><small>${date}</small></div></details>`
  ).join('')+`<p class="helper">${icon('info',15)}조사 기준일에 확인한 자료입니다. 항목을 펼쳐 근거를 읽어 보세요.</p></section>`;
}
const initialDraft={subject:'12월 정산 내역 확인 요청',body:'안녕하세요. I-103 청구액 3,000,000원 중 입금 확인액은 2,700,000원입니다. 차액 300,000원에 해당하는 정산 내역을 확인해 주실 수 있을까요?'};
function decision(s,c) {
  const label={review:'확인 기록 검토',draft:'확인 요청 초안 검토',schedule:'재확인 일정 검토'};
  const original=`<div class="todo"><b>권장 행동</b><p>${c.todo}</p></div>`;
  const result=(title,desc,actions='',warn=false)=>`<div class="todo ${warn?'warn':''}"><b>${title}</b><p>${desc}</p></div>${actions}`;
  const recheck=button('입금 재확인','recheck','','wallet');
  const again='<a class="btn" href="investigations.html#start">새 조사로 이동</a>';
  if(s==='stale')return result('자료가 변경됐습니다','새 입금 내역이 들어와 이전 제안을 저장할 수 없습니다. 최신 기준으로 다시 조사하세요.',again,true);
  if(s==='uncertain')return result('저장 결과 확인 중','응답이 끊겼습니다. 같은 요청의 저장 결과를 확인하세요.',button('저장 결과 확인','saved','','search'),true);
  if(s==='saving')return message('저장 중','검토한 내용을 저장하고 있습니다.','','','spin');
  if(s==='confirmed')return result('내부 확인 기록을 저장했습니다',esc(stash.note||c.note)+'\n장부 금액은 그대로 유지됩니다.');
  if(s==='saved')return result('초안을 저장했습니다 · 미발송',esc(stash.subject||initialDraft.subject)+'\n\n'+esc(stash.body||initialDraft.body));
  if(s==='rejected')return result('제안을 반려했습니다',esc(stash.reason||'담당 부서의 확인이 먼저 필요합니다.')+'\n후속 조치는 생성되지 않았습니다.',again,true);
  if(s==='scheduled')return result('재확인 일정을 등록했습니다',esc((stash.dueAt||'2026-12-30T09:00').replace('T',' '))+' KST\n기한이 되면 이 화면에서 최신 입금을 확인할 수 있습니다.');
  if(s==='due')return result('지금 입금을 확인할 수 있습니다','2026. 12. 30 09:00 KST · 확인 기한 도래\n아래 버튼으로 현재 잔액을 조회하세요.',recheck);
  if(s==='outstanding')return result('입금 후 1,000,000원이 남았습니다','2026. 12. 30 09:05 KST · 3,000,000원 입금\n추가 입금이 배정되면 다시 확인하세요.',recheck,true);
  if(s==='paid')return result('정산 확인 · 현재 잔액 0원','2026. 12. 30 10:00 KST · 총 4,000,000원 입금\n재확인을 마쳤습니다. 위 금액은 조사 당시 기록입니다.');
  if(s==='overpaid')return result('100,000원 초과 입금','2026. 12. 30 09:05 KST · 4,100,000원 입금\n현재 잔액은 −100,000원입니다. 배정 내역을 별도로 확인하세요.',again,true);
  if(s==='checkerror')return result('입금 재확인 실패','원장 조회가 지연되고 있습니다. 기존 일정과 직전 확인 결과는 유지됩니다.',button('다시 확인','recheck'),true);
  if(s==='readonly'||from==='readonly')return original+`<p class="helper">${icon('info',15)}조회 권한으로 열었습니다. 담당자만 저장할 수 있습니다.</p>`;
  return original+`<div class="actions">${button(label[c.act],c.act,'',c.act==='schedule'?'calendar':c.act==='draft'?'mail':'check')}${button('반려','reject','secondary')}</div>`;
}
function detail(s,c){
  const back=`<a class="back" href="${toList(s,c)}">${icon('back',16)}조사 목록</a>`;
  if(s==='loading')return back+blank('조사 내역을 불러오고 있습니다','청구서와 조회 범위를 확인합니다.','','spin');
  if(s==='error')return back+blank('조사 내역을 열 수 없습니다','연결을 확인한 뒤 다시 조회하세요.',button('다시 조회','unknown'));
  if(s==='missing')return back+blank('조사 건을 찾지 못했습니다','목록에서 청구서를 다시 선택하세요.');
  if(s==='denied')return back+blank('이 자료를 열 수 없습니다','접근 권한이 변경됐습니다. 담당자에게 권한을 확인하세요.');
  const labels={scheduled:'일정 등록',confirmed:'검토 기록',saved:'초안 저장',rejected:'반려',due:'기한 도래',outstanding:'일부 입금',paid:'정산 확인',overpaid:'초과 입금',checkerror:'재확인 실패',stale:'자료 변경',uncertain:'결과 확인 중',saving:'저장 중'};
  return back+`<div class="heading case-title"><div class="identity">${identity(c)}<div>
    <div class="line"><h1>${c.name}</h1>${tag(labels[s]||'검토 대기',['rejected','stale','overpaid','checkerror'].includes(s)?'amber':'pill')}</div>
    <p>청구서 ${c.id} · 납기 2026. 12. ${c.due}</p></div></div>
    <div class="minor">2026. 12. 24 기준 · ${from==='evidence'?'반품·계약 대조':'메일·후속 조치'}</div></div>
    <dl class="card balance numbers">${number('청구액',c.price)}${number('입금 배정액',c.paid)}${number('반영 조정액',0)}${number('조사 당시 미수금',c.price-c.paid)}</dl>
    <div class="split">${facts(c)}
    <section class="card panel opinion"><div class="panelhead"><h2>${icon('analysis',20)}${['scheduled','outstanding','due','overpaid','paid','checkerror','stale'].includes(s)?'조사 당시 의견':'조사 의견'}</h2><span class="cue">Codex</span></div>
    ${tag(c.cause,c.color)}<h3>${c.caption}</h3><p>${c.explain}</p>
    <div class="citations">인용 자료 ${c.refs.map(r=>`<button class="mono" type="button" data-source="${r}">${r}</button>`).join('')}</div>
    ${decision(s,c)}</section></div>
    <p class="helper">${icon('info',15)}조사 의견은 검토를 위한 제안입니다. 장부 변경이나 메일 발송은 실행되지 않습니다.</p>`;
}

const modalScenes=['review','draft','schedule','reject','invalid'];
function modal(s,c) {
  const k=s==='invalid'?'draft':s;
  const title={review:'내부 확인 기록',draft:'확인 요청 초안',schedule:'재확인 일정',reject:'제안 반려'}[k];
  const end={review:'기록 승인 및 저장',draft:'초안 승인 및 저장',schedule:'일정 승인 및 등록',reject:'반려 확정'}[k];
  const fields={
    review:`<label>담당자가 확인할 내용<textarea name="note" required maxlength="500">${esc(c.note||'')}</textarea></label>`,
    draft:`<label>제목<input name="subject" maxlength="100" required value="${initialDraft.subject}"></label><label>본문<textarea name="body" required maxlength="2000" ${s==='invalid'?'aria-invalid="true"':''}>${s==='invalid'?'':initialDraft.body}</textarea></label>`,
    schedule:'<label>확인 일시 (한국 시각)<input type="datetime-local" name="dueAt" required min="2026-12-30T00:00" value="2026-12-30T09:00"></label>',
    reject:'<label>반려 사유<textarea name="reason" required maxlength="500" placeholder="담당자가 다시 확인할 이유를 적어 주세요."></textarea></label>'
  }[k];
  const help={review:'내부 기록만 저장됩니다. 장부에는 반영되지 않습니다.',draft:'문안만 저장됩니다. 메일은 발송되지 않습니다.',schedule:'약속일인 12월 29일이 지난 뒤의 시간을 지정하세요.',reject:'반려하면 이 제안으로 초안이나 일정을 만들 수 없습니다.'}[k];
  const d=document.createElement('dialog');d.setAttribute('aria-labelledby','modalTitle');
  d.innerHTML=`<form class="modal-body" id="decisionForm" data-kind="${k}" novalidate>
    <div class="modal-head"><h2 id="modalTitle">${title}</h2><button type="button" data-go="dismiss" aria-label="닫기" class="close">${icon('close',18)}</button></div>
    <p>${c.name} · ${c.id} · 차액 ${fmt(c.price-c.paid)}원</p>
    ${fields}<div class="validation" role="alert">${s==='invalid'?'본문을 입력해 주세요.':''}</div>
    <div class="helper">${icon('info',15)}${help}</div>
    <div class="actions">${button('취소','dismiss','secondary')}<button type="submit" class="btn ${k==='reject'?'danger':''}">${end}</button></div></form>`;
  content.append(d);
  d.addEventListener('cancel',e=>{e.preventDefault();go(c.state)});
  d.showModal();
  d.querySelector('[aria-invalid=true],input,textarea')?.focus();
}
const inDetail=(k)=>baseCases.find(c=>c.state===k);
const remembered=new Map();
function render() {
  clearTimeout(timer);
  const key=location.hash.slice(1);
  scene=Object.hasOwn(scenes,key)?key:list?'complete':'return';
  document.body.dataset.scene=scene;
  document.title=scenes[scene]+' · 정산노트';
  $('#live').textContent=scenes[scene];
  selector.value=scene;
  $('#role').textContent=scene==='readonly'||from==='readonly'?'조회자':'정산 담당자';
  $('#jump').innerHTML=scene==='scheduled'?button('기한 도래 보기','due','secondary small'):scene==='running'?button('결과 보기','complete','secondary small'):'';
  if(list){
    content.innerHTML=overview(scene);
    if($('#filter')) { rows(scene); $('#filter').addEventListener('input',()=>rows(scene)) }
  } else {
    const requested=inDetail(params.get('target'));
    const fallback=defaultCase(scene);
    const hold=remembered.get(scene);
    const match=(c)=>c&&((['review','confirmed'].includes(scene)&&c.act==='review')||['reject','rejected','saving'].includes(scene));
    inspect=match(hold)?hold:match(requested)?requested:fallback;
    if(inDetail(scene))stash={};
    content.innerHTML=detail(scene,inspect);
    if(modalScenes.includes(scene))modal(scene,inspect);
  }
  if(!modalScenes.includes(scene)) {content.focus({preventScroll:true});window.scrollTo(0,0)}
}
selector.addEventListener('change',()=>{
  stash={};remembered.clear();currentStage='complete';nextScene='';
  previousSchedule=selector.value==='followups';
  if(location.search)location.href=location.pathname.split('/').pop()+'#'+selector.value;
  else go(selector.value);
});
document.addEventListener('click',e=>{
  const cite=e.target.closest('[data-source]');
  if(cite){
    const block=document.querySelector('[data-ref="'+cite.dataset.source+'"]');
    if(block){block.open=true;block.querySelector('summary').focus();block.scrollIntoView({block:'center'})}
    return;
  }
  const target=e.target.closest('[data-go]')?.dataset.go;
  if(!target)return;
  if(target==='clear'){ $('#filter').value='';rows(scene);$('#filter').focus();return }
  if(target==='dismiss'){go(inspect.state);return}
  if(target==='retry'){ nextScene=scene==='partial'?'retry':'';go('running');return }
  if(target==='recheck'){ go(scene==='outstanding'?'paid':'outstanding');return }
  if(target==='denied'){ $('#live').textContent='여전히 조회 권한이 없습니다.';e.target.textContent='권한 변경 없음';e.target.disabled=true;return }
  if(!list&&modalScenes.includes(target))remembered.set(target,inspect);
  if(target==='cancelled')nextScene='';
  go(target);
});
document.addEventListener('submit',e=>{
  e.preventDefault();
  const f=e.target,data=Object.fromEntries(new FormData(f));
  if(f.id==='runForm'){
    currentStage=data.stage;nextScene=data.date==='14'?'empty':data.stage;
    if(data.stage==='balances'||data.date==='14'){go(nextScene);return}
    go('running');return;
  }
  if(f.id!=='decisionForm')return;
  f.querySelectorAll('[aria-invalid]').forEach(el=>el.removeAttribute('aria-invalid'));
  const bad=[...f.querySelectorAll('[required]')].find(el=>!el.value.trim()||!el.validity.valid);
  if(bad){
    f.querySelector('.validation').textContent={reason:'반려 사유를 입력해 주세요.',note:'확인 내용을 입력해 주세요.',subject:'제목을 입력해 주세요.',body:'본문을 입력해 주세요.',dueAt:'12월 30일 0시 이후의 일시를 선택하세요.'}[bad.name];
    bad.setAttribute('aria-invalid','true');bad.focus();return;
  }
  stash=Object.fromEntries(Object.entries(data).map(([k,v])=>[k,v.trim()]));
  const dest={review:'confirmed',reject:'rejected',draft:'saved',schedule:'scheduled'}[f.dataset.kind];
  remembered.set('saving',inspect);remembered.set(dest,inspect);nextScene=dest;
  f.querySelector('[type=submit]').disabled=true;go('saving');
});
window.addEventListener('hashchange',()=>{
  render();
  if(list&&scene==='running'&&nextScene){
    later(nextScene==='retry'?'complete':nextScene,2600);
  }
  if(!list&&scene==='saving'&&nextScene)later(nextScene,650);
});
render();
})();
