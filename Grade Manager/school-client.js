import { auth, db } from './firebase-config.js';
import {
  GoogleAuthProvider, onAuthStateChanged, signInWithPopup, signOut
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import {
  collection, doc, getDoc, getDocs, query, where, writeBatch, setDoc, runTransaction,
  updateDoc, deleteDoc, serverTimestamp, onSnapshot
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';

const STORAGE_KEY='aulaClara.percentageManager.v1';
const SELECTED_KEY='school.current.';
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const groupKey=(termId,groupId)=>`${termId}__${groupId}`;
const validState=x=>x&&Array.isArray(x.terms);
const stableStringify=value=>JSON.stringify(value,(_key,val)=>val&&typeof val==='object'&&!Array.isArray(val)?Object.fromEntries(Object.keys(val).sort().map(k=>[k,val[k]])):val);

function makeSchoolState(rows){
  const byTerm=new Map();
  for(const row of rows){
    const d=row.data, termId=d.termId, group=d.group;
    if(!termId||!group?.id)continue;
    if(!byTerm.has(termId))byTerm.set(termId,{id:termId,name:d.termName||'Periodo escolar',groups:[],activeGroupId:group.id,students:[],assessments:[],grades:{},passMark:Number(d.passMark)||70});
    const t=byTerm.get(termId);t.groups.push(group);
    t.students.push(...(Array.isArray(d.students)?d.students:[]));
    t.assessments.push(...(Array.isArray(d.assessments)?d.assessments:[]));
    Object.assign(t.grades,d.grades||{});
  }
  const terms=[...byTerm.values()];
  return {terms,activeTermId:terms[0]?.id||null};
}

function splitSchoolState(state){
  const rows=[];
  for(const t of state.terms||[])for(const g of t.groups||[]){
    const students=(t.students||[]).filter(s=>s.groupId===g.id);
    const grades={};for(const s of students)if(t.grades?.[s.id])grades[s.id]=t.grades[s.id];
    rows.push({key:groupKey(t.id,g.id),data:{termId:t.id,termName:t.name,group:g,students,assessments:(t.assessments||[]).filter(a=>a.groupId===g.id),grades,passMark:Number(t.passMark)||70}});
  }
  return rows;
}

async function readAccessibleRows(schoolId,user,role){
  const root=collection(db,'schools',schoolId,'classData');
  if(role==='principal'){
    const snap=await getDocs(root);return {rows:snap.docs.map(x=>({key:x.id,data:x.data()})),assignmentKeys:[]};
  }
  const assignmentSnap=await getDocs(collection(db,'schools',schoolId,'members',user.uid,'assignments'));
  const rows=[];
  for(const assignment of assignmentSnap.docs){
    const groupDoc=await getDoc(doc(db,'schools',schoolId,'classData',assignment.id));
    if(groupDoc.exists())rows.push({key:groupDoc.id,data:groupDoc.data()});
  }
  return {rows,assignmentKeys:assignmentSnap.docs.map(x=>x.id)};
}

async function openSchool(schoolId,user){
  const schoolRef=doc(db,'schools',schoolId),memberRef=doc(db,'schools',schoolId,'members',user.uid);
  const [schoolSnap,memberSnap]=await Promise.all([getDoc(schoolRef),getDoc(memberRef)]);
  if(!schoolSnap.exists()||!memberSnap.exists())throw new Error('Tu cuenta todavía no tiene acceso a esta escuela.');
  const school=schoolSnap.data(),member=memberSnap.data();
  if(school.status!=='active'||member.active!==true)throw new Error('Esta escuela o cuenta está desactivada.');
  if(!['principal','teacher'].includes(member.role))throw new Error('El rol de tu cuenta no es válido.');
  const accessible=await readAccessibleRows(schoolId,user,member.role),rows=accessible.rows;
  if(member.role==='teacher'&&!rows.length)throw new Error('La dirección todavía debe asignarte al menos un grupo.');
  const state=makeSchoolState(rows);
  localStorage.setItem(STORAGE_KEY,JSON.stringify(state));
  localStorage.setItem(SELECTED_KEY+user.uid,schoolId);
  return {schoolId,school,member,role:member.role,user,knownKeys:rows.map(x=>x.key),assignmentKeys:accessible.assignmentKeys,baselines:new Map(rows.map(x=>[x.key,stableStringify(x.data)]))};
}

function codeDoc(code){return doc(db,'organizationCodes',String(code||'').trim().toUpperCase())}

async function createOrganization(user,name,code,importLegacy){
  const schoolId=crypto.randomUUID(), token=String(code||'').trim().toUpperCase();
  if(!name.trim()||!token)throw new Error('Escribe el nombre de la escuela y el número de registro.');
  let old=null;
  if(importLegacy){
    try{const local=JSON.parse(localStorage.getItem(STORAGE_KEY)||'null');if(validState(local))old=local}catch{}
    if(!validState(old)){
      try{const previous=await getDoc(doc(db,'users',user.uid,'appData','main'));if(previous.exists()){const legacy=previous.data();old=validState(legacy.state)?legacy.state:(validState(legacy)?legacy:null)}}catch(e){throw new Error('No se pudo leer tu copia anterior de Firebase. Revisa que estén publicadas las reglas nuevas con acceso de lectura a tu propio respaldo. '+e.message)}
    }
  }
  const schoolRef=doc(db,'schools',schoolId), directoryRef=doc(db,'schoolDirectory',schoolId);
  const memberRef=doc(db,'schools',schoolId,'members',user.uid);
  const indexRef=doc(db,'userSchools',user.uid,'schools',schoolId);
  const codeRef=codeDoc(token),batch=writeBatch(db);
  batch.set(schoolRef,{name:name.trim(),status:'active',principalUid:user.uid,registrationCodeId:token,createdAt:serverTimestamp()});
  batch.set(directoryRef,{name:name.trim(),status:'active'});
  batch.set(memberRef,{role:'principal',email:user.email||'',displayName:user.displayName||'',active:true,createdAt:serverTimestamp()});
  batch.set(indexRef,{name:name.trim(),role:'principal'});
  batch.update(codeRef,{used:true,usedBy:user.uid,schoolId,usedAt:serverTimestamp()});
  await batch.commit();
  if(validState(old)&&old.terms.length){
    try{const rows=splitSchoolState(old);for(let i=0;i<rows.length;i+=400){const b=writeBatch(db);for(const row of rows.slice(i,i+400))b.set(doc(db,'schools',schoolId,'classData',row.key),row.data);await b.commit()}}
    catch(e){alert('La escuela quedó creada, pero no se pudo importar toda la copia. Podrás importarla desde el respaldo después de entrar. '+(e.message||''))}
  }
  return openSchool(schoolId,user);
}

async function submitJoinRequest(user,schoolId){
  const memberRef=doc(db,'schools',schoolId,'members',user.uid);
  if((await getDoc(memberRef)).exists())return openSchool(schoolId,user);
  const requestRef=doc(db,'schools',schoolId,'joinRequests',user.uid),existing=await getDoc(requestRef);
  if(existing.exists()&&existing.data().status==='pending')throw new Error('Ya tienes una solicitud pendiente para esta escuela.');
  await setDoc(requestRef,{
    uid:user.uid,email:user.email||'',displayName:user.displayName||'',status:'pending',createdAt:serverTimestamp()
  });
  return null;
}

function renderChoices(user){
  const gate=document.querySelector('#authGate'),app=document.querySelector('#appRoot');
  app.classList.add('hidden');gate.classList.remove('hidden');
  gate.innerHTML=`<div style="max-width:760px;margin:auto;padding:28px"><h1 style="color:#17365d">Accede a una escuela</h1><p>Sesión: ${esc(user.email||'cuenta de Google')}</p><p id="workspaceMessage" class="notice hidden"></p><div id="memberSchools"></div><div style="display:flex;gap:8px;flex-wrap:wrap;margin:16px 0"><button class="btn primary" id="showCreate">Crear organización</button><button class="btn" id="showJoin">Unirme a una escuela</button><button class="btn small" id="workspaceSignOut">Cerrar sesión</button></div><div id="createPane" class="card hidden" style="padding:18px"><h2>Registrar escuela</h2><form id="createSchoolForm"><label class="field">Nombre de la escuela<input id="schoolNameInput" required maxlength="120"></label><label class="field" style="margin-top:10px">Número de cuenta de un solo uso<input id="orgCodeInput" required autocomplete="off"></label><label style="display:block;margin:12px 0"><input type="checkbox" id="importLocalData"> Importar los registros anteriores guardados en este navegador o en Firebase</label><button class="btn primary" type="submit">Crear escuela</button></form></div><div id="joinPane" class="card hidden" style="padding:18px"><h2>Solicitar acceso</h2><form id="joinSchoolForm"><label class="field">Escuela<select id="schoolDirectorySelect" required></select></label><button class="btn primary" type="submit" style="margin-top:12px">Enviar solicitud</button></form></div></div>`;
  const message=(s)=>{const el=gate.querySelector('#workspaceMessage');el.textContent=s;el.classList.remove('hidden')};
  const create=gate.querySelector('#createPane'),join=gate.querySelector('#joinPane');
  const workspace={gate,message,finish:ctx=>{globalThis.schoolContext=ctx;gate.classList.add('hidden');app.classList.remove('hidden');document.querySelector('#schoolNameLabel').textContent=' · '+ctx.school.name;document.querySelector('#signedInAs').textContent='Sesión: '+(ctx.user.email||'cuenta de Google');installSchoolManager(ctx);return ctx}};
  gate.querySelector('#showCreate').onclick=()=>{create.classList.remove('hidden');join.classList.add('hidden')};
  gate.querySelector('#showJoin').onclick=async()=>{join.classList.remove('hidden');create.classList.add('hidden');try{const snap=await getDocs(query(collection(db,'schoolDirectory'),where('status','==','active')));gate.querySelector('#schoolDirectorySelect').innerHTML=snap.docs.map(x=>`<option value="${esc(x.id)}">${esc(x.data().name)}</option>`).join('')}catch(e){message('No se pudo cargar la lista de escuelas: '+e.message)}};
  gate.querySelector('#workspaceSignOut').onclick=async()=>{await signOut(auth);location.reload()};
  gate.querySelector('#createSchoolForm').onsubmit=async e=>{e.preventDefault();try{const ctx=await createOrganization(user,gate.querySelector('#schoolNameInput').value,gate.querySelector('#orgCodeInput').value,gate.querySelector('#importLocalData').checked);return workspace.finish(ctx)}catch(err){message('No se pudo registrar la escuela. Revisa el número de cuenta o si ya se usó. '+(err.message||''))}};
  gate.querySelector('#joinSchoolForm').onsubmit=async e=>{e.preventDefault();try{const sid=gate.querySelector('#schoolDirectorySelect').value;if(!sid)throw new Error('No hay escuelas disponibles.');const ctx=await submitJoinRequest(user,sid);if(ctx)return workspace.finish(ctx);message('Solicitud enviada. La dirección debe aprobarte y asignarte al menos un grupo. Después, vuelve a iniciar sesión.')}catch(err){message('No se pudo enviar la solicitud: '+(err.message||err))}};
  return workspace;
}

async function showMemberSchools(user,workspace){
  const host=workspace.gate.querySelector('#memberSchools');
  const snap=await getDocs(collection(db,'userSchools',user.uid,'schools'));
  if(!snap.size)return;
  host.innerHTML='<h2>Tus escuelas</h2>'+snap.docs.map(x=>`<button class="btn" data-school="${esc(x.id)}" style="margin:4px">${esc(x.data().name)} · ${esc(x.data().role)}</button>`).join('');
  host.querySelectorAll('[data-school]').forEach(button=>button.onclick=async()=>{
    try{const ctx=await openSchool(button.dataset.school,user);workspace.finish(ctx)}catch(e){workspace.message(e.message||String(e))}
  });
}

async function persistSchoolState(ctx,state){
  const rows=splitSchoolState(state),next=new Set(rows.map(x=>x.key));
  for(const row of rows){
    const ref=doc(db,'schools',ctx.schoolId,'classData',row.key),expected=ctx.baselines.get(row.key),signature=stableStringify(row.data);
    if(expected===signature)continue;
    await runTransaction(db,async tx=>{const current=await tx.get(ref);if(expected===undefined?current.exists():!current.exists()||stableStringify(current.data())!==expected)throw new Error('Un grupo cambió desde otra sesión. Exporta una copia de tus cambios y vuelve a abrir la escuela para cargar la versión actualizada.');tx.set(ref,row.data)});
    ctx.baselines.set(row.key,signature);
  }
  if(ctx.role==='principal')for(const old of ctx.knownKeys)if(!next.has(old)){
    const ref=doc(db,'schools',ctx.schoolId,'classData',old),expected=ctx.baselines.get(old);
    await runTransaction(db,async tx=>{const current=await tx.get(ref);if(expected!==undefined&&current.exists()&&stableStringify(current.data())!==expected)throw new Error('Un grupo cambió desde otra sesión. Exporta una copia de tus cambios y vuelve a abrir la escuela.');if(current.exists())tx.delete(ref)});
    ctx.baselines.delete(old);
  }
  ctx.knownKeys=[...next];
}

function installSchoolManager(ctx){
  const button=document.querySelector('#schoolAccessButton'),panel=document.querySelector('#schoolAccessPanel');
  if(ctx.role!=='principal'){button.classList.add('hidden');return}
  button.classList.remove('hidden');
  button.onclick=async()=>{panel.classList.toggle('hidden');if(!panel.classList.contains('hidden'))await refreshSchoolManager(ctx)};
  panel.querySelector('#refreshSchoolAccess').onclick=()=>refreshSchoolManager(ctx);
}

function watchTeacherAssignments(ctx){
  if(ctx.role!=='teacher')return;
  const known=JSON.stringify([...ctx.assignmentKeys].sort());
  onSnapshot(collection(db,'schools',ctx.schoolId,'members',ctx.user.uid,'assignments'),snap=>{
    const latest=JSON.stringify(snap.docs.map(x=>x.id).sort());
    if(latest!==known)location.reload();
  });
}

async function refreshSchoolManager(ctx){
  const root=document.querySelector('#schoolAccessContent'),schoolPath=['schools',ctx.schoolId];
  try{
    const [reqSnap,groupSnap,memberSnap]=await Promise.all([
      getDocs(query(collection(db,...schoolPath,'joinRequests'),where('status','==','pending'))),
      getDocs(collection(db,...schoolPath,'classData')),
      getDocs(query(collection(db,...schoolPath,'members'),where('role','==','teacher')))
    ]);
    const groups=groupSnap.docs.map(x=>({id:x.id,label:`${x.data().termName||'Periodo'} · ${x.data().group?.name||x.id}`}));
    const groupOptions=(prefix,selected=[])=>groups.length?groups.map(g=>`<label style="display:inline-flex;gap:5px;align-items:center;margin:5px 10px 5px 0"><input type="checkbox" data-group="${esc(g.id)}" ${selected.includes(g.id)?'checked':''}>${esc(g.label)}</label>`).join(''):'<span class="help">Crea los grupos antes de asignarlos.</span>';
    const requests=reqSnap.docs.map(x=>`<article class="card" style="padding:12px;margin:8px 0" data-request="${esc(x.id)}"><strong>${esc(x.data().displayName||x.data().email)}</strong><div>${esc(x.data().email)}</div><div>${groupOptions('req-'+x.id)}</div><button class="btn primary" data-approve="${esc(x.id)}">Aprobar y asignar</button> <button class="btn danger" data-deny="${esc(x.id)}">Rechazar</button></article>`).join('')||'<p>No hay solicitudes pendientes.</p>';
    const teachers=await Promise.all(memberSnap.docs.map(async m=>{
      const assignments=await getDocs(collection(db,...schoolPath,'members',m.id,'assignments'));
      const assigned=assignments.docs.map(a=>a.id);
      return `<article class="card" style="padding:12px;margin:8px 0" data-teacher="${esc(m.id)}"><strong>${esc(m.data().displayName||m.data().email)}</strong><div>${esc(m.data().email)}</div><div>${groupOptions('teacher-'+m.id,assigned)}</div><button class="btn" data-save-assignments="${esc(m.id)}">Guardar grupos</button> <button class="btn danger" data-revoke="${esc(m.id)}">Quitar acceso</button></article>`;
    }));
    root.innerHTML=`<h3>Solicitudes de acceso</h3>${requests}<h3>Maestros con acceso</h3>${teachers.join('')||'<p>Aún no hay maestros autorizados.</p>'}`;
    root.querySelectorAll('[data-approve]').forEach(b=>b.onclick=async()=>{
      const card=b.closest('[data-request]'),uid=b.dataset.approve,request=reqSnap.docs.find(x=>x.id===uid)?.data();
      const chosen=[...card.querySelectorAll('[data-group]:checked')].map(x=>x.dataset.group);
      try{const batch=writeBatch(db);batch.update(doc(db,...schoolPath,'joinRequests',uid),{status:'approved',approvedAt:serverTimestamp(),approvedBy:ctx.user.uid});batch.set(doc(db,...schoolPath,'members',uid),{role:'teacher',email:request?.email||'',displayName:request?.displayName||'',active:true,createdAt:serverTimestamp()});batch.set(doc(db,'userSchools',uid,'schools',ctx.schoolId),{name:ctx.school.name,role:'teacher'});await batch.commit();for(const key of chosen)await setDoc(doc(db,...schoolPath,'members',uid,'assignments',key),{groupKey:key,assignedAt:serverTimestamp()});await refreshSchoolManager(ctx)}catch(e){alert('No se pudo aprobar: '+e.message)}
    });
    root.querySelectorAll('[data-deny]').forEach(b=>b.onclick=async()=>{const uid=b.dataset.deny;if(!confirm('¿Rechazar esta solicitud?'))return;try{await updateDoc(doc(db,...schoolPath,'joinRequests',uid),{status:'denied',approvedAt:serverTimestamp(),approvedBy:ctx.user.uid});await refreshSchoolManager(ctx)}catch(e){alert('No se pudo rechazar: '+e.message)}});
    root.querySelectorAll('[data-save-assignments]').forEach(b=>b.onclick=async()=>{
      const card=b.closest('[data-teacher]'),uid=b.dataset.saveAssignments,chosen=new Set([...card.querySelectorAll('[data-group]:checked')].map(x=>x.dataset.group));
      try{const current=await getDocs(collection(db,...schoolPath,'members',uid,'assignments'));for(const a of current.docs)if(!chosen.has(a.id))await deleteDoc(a.ref);for(const key of chosen)await setDoc(doc(db,...schoolPath,'members',uid,'assignments',key),{groupKey:key,assignedAt:serverTimestamp()});await updateDoc(doc(db,...schoolPath,'members',uid),{assignmentVersion:serverTimestamp()});await refreshSchoolManager(ctx)}catch(e){alert('No se pudieron guardar los grupos: '+e.message)}
    });
    root.querySelectorAll('[data-revoke]').forEach(b=>b.onclick=async()=>{
      const uid=b.dataset.revoke;if(!confirm('¿Quitar el acceso de este maestro a la escuela?'))return;
      try{const refs=await getDocs(collection(db,...schoolPath,'members',uid,'assignments')),requestRef=doc(db,...schoolPath,'joinRequests',uid),requestSnap=await getDoc(requestRef),batch=writeBatch(db);batch.delete(doc(db,...schoolPath,'members',uid));batch.delete(doc(db,'userSchools',uid,'schools',ctx.schoolId));if(requestSnap.exists()&&requestSnap.data().status==='approved')batch.update(requestRef,{status:'revoked',approvedBy:ctx.user.uid,approvedAt:serverTimestamp()});await batch.commit();for(const a of refs.docs)await deleteDoc(a.ref);await refreshSchoolManager(ctx)}catch(e){alert('No se pudo quitar el acceso: '+e.message)}
    });
  }catch(e){root.textContent='No se pudo cargar la administración de accesos: '+(e.message||e)}
}

export async function bootSchool(){
  const gate=document.querySelector('#authGate'),appRoot=document.querySelector('#appRoot'),signInButton=document.querySelector('#googleSignIn');
  let signInPending=false;
  signInButton.onclick=async()=>{if(signInPending)return;signInPending=true;signInButton.disabled=true;signInButton.textContent='Esperando a Google…';try{await signInWithPopup(auth,new GoogleAuthProvider())}catch(e){alert('No se pudo iniciar sesión: '+(e.message||e))}finally{signInPending=false;signInButton.disabled=false;signInButton.textContent='Continuar con Google'}};
  document.querySelector('#signOut').onclick=async()=>{await signOut(auth);location.reload()};
  const user=await new Promise(resolve=>{let off=()=>{};off=onAuthStateChanged(auth,u=>{if(u){off();resolve(u)}else{gate.classList.remove('hidden');appRoot.classList.add('hidden')}})});
  const chosen=localStorage.getItem(SELECTED_KEY+user.uid);
  if(chosen){try{const ctx=await openSchool(chosen,user);gate.classList.add('hidden');appRoot.classList.remove('hidden');document.querySelector('#schoolNameLabel').textContent=' · '+ctx.school.name;document.querySelector('#signedInAs').textContent='Sesión: '+(ctx.user.email||'cuenta de Google');installSchoolManager(ctx);watchTeacherAssignments(ctx);onSnapshot(doc(db,'schools',ctx.schoolId,'members',user.uid),s=>{if(!s.exists()||s.data().active!==true){alert('Tu acceso a esta escuela fue retirado.');signOut(auth).then(()=>location.reload())}},()=>{signOut(auth).then(()=>location.reload())});onSnapshot(doc(db,'schools',ctx.schoolId),s=>{if(!s.exists()||s.data().status!=='active'){alert('Esta escuela está desactivada.');signOut(auth).then(()=>location.reload())}},()=>{signOut(auth).then(()=>location.reload())});globalThis.schoolContext=ctx;globalThis.schoolCloudSave=(state)=>{clearTimeout(globalThis.schoolSaveTimer);globalThis.schoolSaveTimer=setTimeout(()=>persistSchoolState(ctx,state).then(()=>{document.querySelector('#saveStatus').textContent='Sincronizado con la escuela'}).catch(e=>{document.querySelector('#saveStatus').textContent=e.message.includes('Un grupo cambió')?'Conflicto con otra sesión: exporta un respaldo y vuelve a abrir la escuela':'Error al sincronizar; conserva una copia de seguridad'}),500)};return ctx}catch(e){localStorage.removeItem(SELECTED_KEY+user.uid);localStorage.setItem(STORAGE_KEY,JSON.stringify({terms:[],activeTermId:null}))}}
  const workspace=renderChoices(user);await showMemberSchools(user,workspace);
  return await new Promise(resolve=>{workspace.finish=ctx=>{globalThis.schoolContext=ctx;globalThis.schoolCloudSave=(state)=>{clearTimeout(globalThis.schoolSaveTimer);globalThis.schoolSaveTimer=setTimeout(()=>persistSchoolState(ctx,state).then(()=>{document.querySelector('#saveStatus').textContent='Sincronizado con la escuela'}).catch(e=>{document.querySelector('#saveStatus').textContent=e.message.includes('Un grupo cambió')?'Conflicto con otra sesión: exporta un respaldo y vuelve a abrir la escuela':'Error al sincronizar; conserva una copia de seguridad'}),500)};workspace.gate.classList.add('hidden');document.querySelector('#appRoot').classList.remove('hidden');document.querySelector('#schoolNameLabel').textContent=' · '+ctx.school.name;document.querySelector('#signedInAs').textContent='Sesión: '+(ctx.user.email||'cuenta de Google');installSchoolManager(ctx);watchTeacherAssignments(ctx);onSnapshot(doc(db,'schools',ctx.schoolId,'members',ctx.user.uid),s=>{if(!s.exists()||s.data().active!==true){alert('Tu acceso a esta escuela fue retirado.');signOut(auth).then(()=>location.reload())}},()=>{signOut(auth).then(()=>location.reload())});onSnapshot(doc(db,'schools',ctx.schoolId),s=>{if(!s.exists()||s.data().status!=='active'){alert('Esta escuela está desactivada.');signOut(auth).then(()=>location.reload())}});resolve(ctx)};});
}
