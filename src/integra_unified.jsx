import React, { useState, useEffect, useMemo } from "react";
// v8.9 - welcome popup + whatsapp fix + UI melhorias

// ─── FIREBASE REALTIME DATABASE ────────────────────
const FIREBASE_CONFIG = {
  apiKey: "AIzaSyBc2krr7dpI11IR7z2VTTPc_Hi0ItGWiG4",
  authDomain: "integra-clinica-9301d.firebaseapp.com",
  databaseURL: "https://integra-clinica-9301d-default-rtdb.firebaseio.com",
  projectId: "integra-clinica-9301d",
  storageBucket: "integra-clinica-9301d.firebasestorage.app",
};

let _fbDb = null;
let _fbReady = false;
let _fbAuthErro = ""; // preenchido se o navegador não conseguir abrir a conexão com o Firebase
const _fbReadyCallbacks = [];

function onFirebaseReady(fn) { if(_fbReady) fn(); else _fbReadyCallbacks.push(fn); }

// Espera o Firebase ficar pronto, mas desiste depois de um tempo (antes, uma falha de conexão
// deixava o formulário do paciente em "Enviando..." para sempre, sem nenhum aviso).
function aguardarFirebase(ms) {
  return new Promise((resolve, reject) => {
    let feito = false;
    const t = setTimeout(()=>{ if(!feito){ feito = true; reject(new Error("tempo_esgotado")); } }, ms);
    onFirebaseReady(()=>{ if(!feito){ feito = true; clearTimeout(t); resolve(); } });
  });
}

// Grava o formulário do paciente SEM nunca apagar o de outra pessoa: se o link já tem um
// formulário de outro CPF, o novo vai para um registro separado. Mesmo CPF = mesmo paciente
// reenviando, e atualiza o próprio registro.
function gravarFormularioSemSobrescrever(idBase, registro) {
  return new Promise((resolve, reject) => {
    const cpfNovo = String(registro.cpf||"").replace(/\D/g,"");
    _fbDb.ref("formularios/"+idBase).transaction(atual => {
      if(atual === null) return registro;
      const cpfAtual = String(atual.cpf||"").replace(/\D/g,"");
      if(cpfNovo && cpfAtual === cpfNovo) return registro;
      return undefined; // já é de outra pessoa: não mexe
    }, (erro, confirmado) => {
      if(erro) { reject(erro); return; }
      if(confirmado) { resolve(idBase); return; }
      const outraChave = idBase+"-"+Math.random().toString(36).slice(2,7);
      _fbDb.ref("formularios/"+outraChave).set({...registro, formId:idBase}).then(()=>resolve(outraChave)).catch(reject);
    }, false);
  });
}

// Identificador de link de formulário: um novo para cada paciente.
function semAcento(t) { return String(t||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().trim(); }
function novoIdFormulario() { return "f"+Date.now().toString(36)+Math.random().toString(36).slice(2,5); }

if(typeof document !== "undefined") {
  const s1 = document.createElement("script");
  s1.src = "https://www.gstatic.com/firebasejs/10.12.0/firebase-app-compat.js";
  s1.onload = () => {
    const s2 = document.createElement("script");
    s2.src = "https://www.gstatic.com/firebasejs/10.12.0/firebase-database-compat.js";
    s2.onload = () => {
      const s3 = document.createElement("script");
      s3.src = "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth-compat.js";
      s3.onload = () => {
        try {
          const app = window.firebase.initializeApp(FIREBASE_CONFIG);
          _fbDb = window.firebase.database();
          // Autenticação anônima — invisível pro usuário (sem tela de login), mas exigida
          // pelas regras de segurança do banco de dados. Sem isso, o banco fica aberto
          // pra qualquer pessoa na internet ler/gravar diretamente, sem passar pelo site.
          window.firebase.auth().signInAnonymously().then(()=>{
            _fbReady = true;
            _fbReadyCallbacks.forEach(fn=>fn());
            _fbReadyCallbacks.length = 0;
          }).catch(e=>{ _fbAuthErro = (e&&(e.code||e.message))||"erro"; console.error("Firebase auth error:", e); });
        } catch(e) { _fbAuthErro = (e&&(e.code||e.message))||"erro"; console.error("Firebase init error:", e); }
      };
      s3.onerror = () => { _fbAuthErro = "script_bloqueado"; };
      document.head.appendChild(s3);
    };
    s2.onerror = () => { _fbAuthErro = "script_bloqueado"; };
    document.head.appendChild(s2);
  };
  s1.onerror = () => { _fbAuthErro = "script_bloqueado"; };
  document.head.appendChild(s1);
}

function sanitizeP2(p2r) {
  if(!p2r) return {achadosDente:{},achadoAtivo:null,segAtivo:null,arcadaAtiva:null,obsTexto:"",obsCorrigido:"",achados:null,obsAchados:{},notasInternas:"",faltouConsulta:false};
  if(!p2r.achadosDente) p2r.achadosDente={};
  if(!p2r.obsAchados) p2r.obsAchados={};
  if(!p2r.achados) p2r.achados=null;
  if(!p2r.obsTexto) p2r.obsTexto="";
  if(p2r.notasInternas===undefined) p2r.notasInternas="";
  if(p2r.faltouConsulta===undefined) p2r.faltouConsulta=false;
  if(!p2r.obsCorrigido) p2r.obsCorrigido="";
  if(p2r.achadoAtivo===undefined) p2r.achadoAtivo=null;
  if(p2r.segAtivo===undefined) p2r.segAtivo=null;
  if(p2r.arcadaAtiva===undefined) p2r.arcadaAtiva=null;
  return p2r;
}

function fbSanitizeKey(str) {
  return (str||"sessao").replace(/[.#$\[\]\/]/g,"_").toLowerCase().slice(0,60);
}

function useFirebaseSync(sessionId, p1, p2, p3, p4State, setP1, setP2, setP3, setP4State) {
  const [fbStatus, setFbStatus] = React.useState("off");
  const [fbSessao, setFbSessao] = React.useState(sessionId||"");
  const [fbConectado, setFbConectado] = React.useState(false);
  const [fbUltimoSync, setFbUltimoSync] = React.useState(null);
  const _skipNextRef = React.useRef(false);
  const _listenerRef = React.useRef(null);
  const _lastWriteRef = React.useRef("");

  const conectar = React.useCallback((sessao) => {
    if(!_fbDb || !sessao) return;
    const key = fbSanitizeKey(sessao);
    setFbSessao(sessao);
    setFbStatus("connecting");
    try { localStorage.setItem("integra_fb_sessao", sessao); } catch(e){}

    if(_listenerRef.current) { _listenerRef.current(); _listenerRef.current = null; }

    const ref = _fbDb.ref("sessoes/"+key);

    // Primeiro: verificar se já existem dados na sessão
    ref.once("value").then((snap) => {
      const existente = snap.val();

      if(existente && existente._p1 && existente._p1.nome) {
        // Sessão já tem dados — PUXAR em vez de sobrescrever
        _lastWriteRef.current = JSON.stringify(existente._ts||"");
        _skipNextRef.current = true;
        try {
          if(existente._p1) setP1(existente._p1);
          if(existente._p2) setP2(sanitizeP2(existente._p2));
          if(existente._p3) {
            const p3r = existente._p3;
            if(!p3r.fc) p3r.fc = [];
            if(!Array.isArray(p3r.fc)) p3r.fc = Object.values(p3r.fc);
            setP3(prev=>({...prev,...p3r,ct:false,bt:false}));
          }
          if(existente._p4) {
            const p4r = existente._p4;
            if(!p4r.procsBase) p4r.procsBase = null;
            if(!p4r.customProcs) p4r.customProcs = [];
            if(!Array.isArray(p4r.customProcs)) p4r.customProcs = Object.values(p4r.customProcs);
            if(p4r.itens && !Array.isArray(p4r.itens)) p4r.itens = Object.values(p4r.itens);
            if(p4r.itens) p4r.itens = p4r.itens.map(it=>({...it,dentes:it.dentes||[],subtopicos:it.subtopicos||[],subtipos:it.subtipos||{},valoresDente:it.valoresDente||{}}));
            setP4State(p4r);
          }
        } catch(e) { console.error("Firebase pull error:", e); }
        setTimeout(()=>{ _skipNextRef.current = false; }, 500);
      } else {
        // Sessão vazia — ENVIAR dados locais
        const tsInicial = Date.now().toString();
        _lastWriteRef.current = JSON.stringify(tsInicial);
        const dadosLocais = JSON.parse(JSON.stringify({
          _ts: tsInicial,
          _lastUpdate: new Date().toISOString(),
          _paciente: p1.nome||"",
          _p1: p1,
          _p2: {...p2, achadosDente:p2.achadosDente||{}, obsAchados:p2.obsAchados||{}},
          _p3: {...p3, fc:p3.fc||[]},
          _p4: p4State ? {...p4State, customProcs:p4State.customProcs||[], itens:(p4State.itens||[]).map(it=>({...it,dentes:it.dentes||[],subtopicos:it.subtopicos||[],subtipos:it.subtipos||{},valoresDente:it.valoresDente||{}}))} : null,
        }));
        ref.set(dadosLocais);
      }

      // Começar a ouvir mudanças do outro computador
      const unsub = ref.on("value", (snap) => {
        const data = snap.val();
        if(!data) { setFbConectado(true); setFbStatus("connected"); return; }
        const hash = JSON.stringify(data._ts||"");
        if(hash === _lastWriteRef.current) return;
        _skipNextRef.current = true;
        try {
          if(data._p1) setP1(data._p1);
          if(data._p2) setP2(sanitizeP2(data._p2));
          if(data._p3) {
            const p3r = data._p3;
            if(!p3r.fc) p3r.fc = [];
            if(!Array.isArray(p3r.fc)) p3r.fc = Object.values(p3r.fc);
            setP3(prev=>({...prev,...p3r}));
          }
          if(data._p4) {
            const p4r = data._p4;
            if(!p4r.procsBase) p4r.procsBase = null;
            if(!p4r.customProcs) p4r.customProcs = [];
            if(!Array.isArray(p4r.customProcs)) p4r.customProcs = Object.values(p4r.customProcs);
            if(p4r.itens && !Array.isArray(p4r.itens)) p4r.itens = Object.values(p4r.itens);
            if(p4r.itens) p4r.itens = p4r.itens.map(it=>({...it,dentes:it.dentes||[],subtopicos:it.subtopicos||[],subtipos:it.subtipos||{},valoresDente:it.valoresDente||{}}));
            setP4State(p4r);
          }
        } catch(e) { console.error("Firebase sync parse error:", e); }
        setFbUltimoSync(new Date());
        setFbConectado(true);
        setFbStatus("connected");
        setTimeout(()=>{ _skipNextRef.current = false; }, 500);
      });
      _listenerRef.current = () => ref.off("value", unsub);
      setFbConectado(true);
      setFbStatus("connected");
    }).catch(e => {
      console.error("Firebase connect error:", e);
      setFbStatus("off");
    });
  },[p1,p2,p3,p4State,setP1,setP2,setP3,setP4State]);

  const salvar = React.useCallback(() => {
    if(!_fbDb || !fbSessao || _skipNextRef.current) return;
    const key = fbSanitizeKey(fbSessao);
    const ts = Date.now().toString();
    _lastWriteRef.current = JSON.stringify(ts);
    // Firebase remove arrays vazios e undefined — usar JSON parse/stringify para limpar
    const clean = JSON.parse(JSON.stringify({
      _ts: ts,
      _lastUpdate: new Date().toISOString(),
      _paciente: p1.nome||"",
      _p1: p1,
      _p2: {...p2, achadosDente:p2.achadosDente||{}, obsAchados:p2.obsAchados||{}},
      _p3: {...p3, fc:p3.fc||[]},
      _p4: p4State ? {...p4State, customProcs:p4State.customProcs||[], itens:(p4State.itens||[]).map(it=>({...it,dentes:it.dentes||[],subtopicos:it.subtopicos||[],subtipos:it.subtipos||{},valoresDente:it.valoresDente||{}}))} : null,
    }));
    _fbDb.ref("sessoes/"+key).set(clean).catch(e=>console.error("Firebase write error:",e));
  },[fbSessao,p1,p2,p3,p4State]);

  const desconectar = React.useCallback(() => {
    if(_listenerRef.current) { _listenerRef.current(); _listenerRef.current = null; }
    setFbConectado(false);
    setFbStatus("off");
    setFbSessao("");
    try { localStorage.removeItem("integra_fb_sessao"); } catch(e){}
  },[]);

  React.useEffect(()=>{
    if(!fbConectado || !fbSessao || _skipNextRef.current) return;
    const t = setTimeout(()=>salvar(), 2000);
    return ()=>clearTimeout(t);
  },[p1,p2,p3,p4State,fbConectado,fbSessao,salvar]);

  return { fbStatus, fbSessao, fbConectado, fbUltimoSync, conectar, desconectar, salvar, setFbSessao };
}


// CSS de impressão global
if(typeof document !== "undefined" && !document.getElementById("integra-print-css")) {
  const _s = document.createElement("style");
  _s.id = "integra-print-css";
  _s.textContent = `
    @media print {
      * { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
      html, body { margin: 0 !important; padding: 0 !important; background: #fff !important; }
      #root { background: #fff !important; }
      #root > div { padding: 0 !important; background: #fff !important; }
      .no-print { display: none !important; }
      .relatorio-outer {
        max-width: 100% !important;
        padding: 0 !important;
        margin: 0 !important;
      }
      .relatorio-container {
        border: none !important;
        border-radius: 0 !important;
        box-shadow: none !important;
        width: 100% !important;
        max-width: 100% !important;
        display: block !important;
        min-height: auto !important;
        overflow: visible !important;
      }
      /* Header/footer apenas na página 1 — sem repetir */
      .rel-header {
        position: relative;
        background: #fff !important;
      }
      .rel-footer {
        position: relative;
        background: #fff !important;
      }
      /* Conteúdo sem padding extra */
      .rel-content {
        padding-top: 22px !important;
        padding-bottom: 22px !important;
      }
      /* Títulos nunca ficam sozinhos no fim da página */
      .rel-section-title {
        break-after: avoid !important;
        page-break-after: avoid !important;
      }
      /* Cards não quebram no meio */
      .rel-card {
        break-inside: avoid !important;
        page-break-inside: avoid !important;
      }
      @page { margin: 15mm 10mm 12mm 10mm; size: A4 portrait; }
    }
  `;
  document.head.appendChild(_s);
}


// v5.0 - procedimentos editáveis + paleta

// ─── NOMES DOS DENTES ───────────────────────────────────────────────────────
const NOMES_DENTES = {
  // Superiores direitos
  18:"18 – 3º molar sup. dir.", 17:"17 – 2º molar sup. dir.", 16:"16 – 1º molar sup. dir.",
  15:"15 – 2º pré-molar sup. dir.", 14:"14 – 1º pré-molar sup. dir.",
  13:"13 – canino sup. dir.", 12:"12 – incisivo lat. sup. dir.", 11:"11 – incisivo cent. sup. dir.",
  // Superiores esquerdos
  21:"21 – incisivo cent. sup. esq.", 22:"22 – incisivo lat. sup. esq.",
  23:"23 – canino sup. esq.", 24:"24 – 1º pré-molar sup. esq.", 25:"25 – 2º pré-molar sup. esq.",
  26:"26 – 1º molar sup. esq.", 27:"27 – 2º molar sup. esq.", 28:"28 – 3º molar sup. esq.",
  // Inferiores esquerdos
  38:"38 – 3º molar inf. esq.", 37:"37 – 2º molar inf. esq.", 36:"36 – 1º molar inf. esq.",
  35:"35 – 2º pré-molar inf. esq.", 34:"34 – 1º pré-molar inf. esq.",
  33:"33 – canino inf. esq.", 32:"32 – incisivo lat. inf. esq.", 31:"31 – incisivo cent. inf. esq.",
  // Inferiores direitos
  41:"41 – incisivo cent. inf. dir.", 42:"42 – incisivo lat. inf. dir.",
  43:"43 – canino inf. dir.", 44:"44 – 1º pré-molar inf. dir.", 45:"45 – 2º pré-molar inf. dir.",
  46:"46 – 1º molar inf. dir.", 47:"47 – 2º molar inf. dir.", 48:"48 – 3º molar inf. dir.",
  // Decíduos superiores
  55:"55 – 2º molar dec. sup. dir.", 54:"54 – 1º molar dec. sup. dir.",
  53:"53 – canino dec. sup. dir.", 52:"52 – incisivo lat. dec. sup. dir.", 51:"51 – incisivo cent. dec. sup. dir.",
  61:"61 – incisivo cent. dec. sup. esq.", 62:"62 – incisivo lat. dec. sup. esq.",
  63:"63 – canino dec. sup. esq.", 64:"64 – 1º molar dec. sup. esq.", 65:"65 – 2º molar dec. sup. esq.",
  // Decíduos inferiores
  75:"75 – 2º molar dec. inf. esq.", 74:"74 – 1º molar dec. inf. esq.",
  73:"73 – canino dec. inf. esq.", 72:"72 – incisivo lat. dec. inf. esq.", 71:"71 – incisivo cent. dec. inf. esq.",
  81:"81 – incisivo cent. dec. inf. dir.", 82:"82 – incisivo lat. dec. inf. dir.",
  83:"83 – canino dec. inf. dir.", 84:"84 – 1º molar dec. inf. dir.", 85:"85 – 2º molar dec. inf. dir.",
};

function nomeDente(n) { return NOMES_DENTES[n] || String(n); }
function listaDentes(arr) {
  if(!arr||!arr.length) return "—";
  return arr.sort((a,b)=>a-b).map(n=>nomeDente(n)).join("\n");
}

// ─── PALETA ───────────────────────────────────────
const GOLD = "#B8962E", GOLD_DARK = "#7A6020", GOLD_LIGHT = "#D4B96A";

// ─── LOGO OFICIAL ──────────────────────────────────
const LOGO_DOURADO="data:image/png;base64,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";
const LOGO_CINZA="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAggAAADyCAMAAAAftM0HAAAAwFBMVEXl2tDismTTuGnTuGnp05GysWX08uvixXDW0q3/f3/3sbH/AADe1Wjg0qe7uz3j4Nfw7eZ/fwD/AP+097QAAP9//3+0amqZmZn/fwDjzIh/f/+1tfIA/wAA//9VVVX/vz9/AAC/fz+qf6q/////f///qv/cwG0AAADZ19D////UuWrl49vY1s/Y1s/Y18/Y1s/Y1s/Y1s/W1tDMy8uqqqrg3tflzonr6eJ/f3++vr7dwW7//3///wD//7HTuGnTuGkFDsHAAAAAQHRSTlMNDJ9f7gP7/g0CBAELsgSmcAIBBAECAwUCZQIEAQEDBAIEBgQCA5MA/QH9/tNuro0vThEHA/79/gIE/gIBA88v+pxD1AAALtRJREFUeNrtXQd74ziSpSTLtmx3z87M5t27vUzCzKlFmpT1///VVQEMAAgwyKZTA999s32yRJDEQ6HqVbLsRaOo6jlf2+028N9qf2+b8UmGteTL9Wbe9zbPN8/bXWXbxEDhCwLhUMAS7871X6dgYO8eH59uHp93ZypDiHnLXwkIG4IweL7Z2lMLS+ztzSOOm8ft7gF/Wpn3/EWAUB9gLc/bxydY3rO9H/3un+3NYzsAENsznCfVwYiFLwAEgiu/2z7SfQ4ioZo6GW4e+/HUHBHV3rzszw2Eeo9nQgMDHJupw2H7KIwnPCI25lV/biDsD1Q1eHrq13VrS6t6X9PR4KY+Pw4G/Pz/znVhXvdnBUKxl2EA43nTLmldVPv9Zs8gcA//2lTwi+3To2Lc7GwjFT6xRGg0RGF77+zMPuy5ZX3YbDadCvDwrATCo4HBpwUC2Zw51YAXCXu67JvNebfbbrfPbMC/tkAp7pQ4gAOlNm/7cwKhss+P6kXd4YGx2z4zVfDm5gkH/u+jdjzt7o3Z8EmBcG9v1Mc9GIQAgptHXPzHgYWgxsHzxv7VvO1PejT82d7p9jhsfiSRn/EwOJ/PoCPAf+k5ofn+1qiKnxcI99XmWSvrwat0Vq2tRoic7YN52Z/Waqi0ImG32TDOcbM/FITSCITakmcNbGzjhvzEQKg5t4FsA9jFZj9giO5EepknEYzj6TPzCBvNwoKoJ5USOJqzZHMwJ8NnBgJakDqRcDf/62gz7I3/8TMzi5VO+YOlPai+rREgz0A9GJnwiYFQaEWC8tQnsl+iH9uN/WBe9+f1Nfy10viQnjVaBTisB7T0FtwPT89nuzKmw6eVCGp1EWJTz8qohI0tBS8wzXJDeSY4HgzN/DmBAGu9G54KcOJv9I7rmvosn3s3xdN2j5cBobD9bhSFT0ooobdBPBowOhkO+009GtLExMJTq05sQNfAK4GiYGTC5wPCBnAArqXtMy8Ntrsmbskey3/Av58BC1R1RAPjwX7YPlJF4c689E8GhL19xhiTba8lQPDh2Z550FdweuzxiAB/057aH+yUORuZ8MmA0OAAYw+eW2mAMNjMDTCpGs1xx0JSfv1riwTjh/xMQEAcUE3/XxubKgpUQ1zID5KNeMmHH1c/rm6HMsGwjh8WCBWTAztYtPt6A4rCDlZvv9xzVO9rXum4vYJxa59ES8Pg4MMCgQAO6LnwL5tlNwMMqpcHHWYtEjhEEUBFahbigwKholFqO/t7J7n3rxJ72sqEukUCgWsnYXBrhMJHBML9d+o92nWHeXF4rRDkP1MkfGuAgDCIQufoxnZp1uJDAKGuB4nt62Sk7O2/ARL+Bv9LVQOEgeO5QWlEwkeRCN9rweX4tFa46UODhAQmjwOEwbdvjhsRg4QPAASIXKe88IEp+mgwPD+stDQ1sb9RhTGNvfzoeVdXP34EbmBMyI8ABIw1pMnraCCyYJTzalGG1T1VE3zv6DjBFTILV1eOE4FJYcY7A+EeHAFY04I6Fff0YFgvZZWQzH6ApXfhTEAL4scPwIJ3DCVywYx3AMKBxSE9sRJYcDCAm3CzUhBJyTREx/Guvv2gMEAkgEhIzOHw7kDoIxPRyYz/3hTruIZgrUvQEK8dVA1aGKBIcFzfAOHdgVA/PAtFLTDLdZUSWMS+9T3XpapBDwMcoeulBgjvDITNMAyJlsAir48DgAFoiN8kFODZ4IFIMKTS+wJBEYXelMC6f239IDw6V1cDGCAQvh09i5jiOu8JhIMyse3p5mn78MrFLYhtOc63AQoadRF4ZmNBvicQKl3C4vbVF6awQRf4oR6eIZXeGQi1rUlYPNv/+epKQuQ4VzqRAKSSQcL7AeGgTVh8/apHwFqHRyQTFUD4cXUMjMPhHYGw1yQsPq2Ryl7aUe780ImE3IiE9wPCrywWSVkPj6zBJATH4IcaCMgzGyC8FxD2tboqys22JqtQi7Gr0xK+OU5aGyS8ExCIJvH9abdKAgKxE8/9dqXWEryj4ZnfT0fYaFTFh/t6HW+Df/TUQLi6OnqJ0RffCwg7XUmU00pe6MRzdIYDigRDKr0PEDaaIifneqWSuSASlKQSSAlQEjzLHA7vAwRdPbzVKieDlqAgldAB4YFHyjNhCe8EhK2uHt7dekgIJS0BvVBXnuPmQWzS395NIuyeHxXVtFdMWs6QVOKBADj4xYFw5iAy6/GubmhIXpdKYM3o5fYiJCCp1EWpAYHgAQzCqAlkM+N9eARMaaQlsHgs7NasYkBdT8wbTYMTvKPr+REmw5pj4X0DU1ghg2ehiuKaA3hmN6BBi1dX104OMIDbMFEpHyCvgYaq7ppOjVRVJOsCIXY91BDpmRDEdywL0oyPkPL2fb/DzAZWAmvlqiaksLwjngmthmhQ8HGAQLuz7WgJrJvtZuWVKZFUwnBmqiEaafCRgLDBsITd4RayVB/O6xfVT73j0fMToxp8NCCwEilnu36b1r0Y2B4jDIxn4YMBoaBA2GB02v2b1DRKQPZk5kz4cEBgvf02b9lxx6gGHxEImAP99PyWtTANDD4wEExHhZ8eCBsEwtZUxzVAwEL62+JtdIO7E467U7byPN0w67xQIphuCgYIFAhvUC67sCO/G6vGpSVRN27NQn84ZTG1/WuXjeOayY4QB+V0w8S/LQQCkwgVWdVqDN1meXLPLlZ1dTfzuIGJiJ0NhEPHLO7367IHlpe3C7RihhuNmn+Deb4qxVw/gLvpfLb/umoMc7tAK+Y1VRgF1c9jyr/PL8F7eL55PNMIRghQOpD1wtRagbBq8nNpx72KYIp5LotHADf0nvZsfNrV+/XcjjmnwxUr6qS9KmJUhAVAeNhDYMp2S8OZId/NXi+CudfhVlTmM6zb1czjGYEwGwjQ8ZWW5m8jmc/3a3FLpNMV16yGgDppJxFCUhIzJgYCof7OVAMhBbZai056Ex2u4HRSJzb7fZZEAGHw63nQznmdxIa30uEyTid1IitJlw1r7ZGsPRbez62FEgE1xKdBab1iJR3u2Olw6Xq6Ii3M0g7vZxzOkuFBFnr9sHt+fFJVUKpXCUrqdcV1ecXQdcyYPYB83ch5j13lnM06hXPyTodbUZkHwOVmeRcAwbceNMX1njcruPEJpyvm8ZpGQ2IWd9GILU25TRQJp3WP7mi9o4E3TsyYoyREFhTgVVdVWyOSteKO7jVrowjGiRkzVARi7W11nUVMjS9ef6d2RzfMvR4QUqMrLgNCaFsVtG950tRVe33RnTodr7hmSUXOODFjlooAhNJJKxJePSda0hXLFXXFjmB2XDOmBoaKgWOuVpfcxCK81au7Hnle8WSvWZKlHYEZkyNMWQcXdeMOFAnFq9dT6+ik2zWtx8jtTz8zZndw0YiEx+3rOhwIKTkf9IqFs7I+GMH1jWNxxmBu6H2tKbYIoWvklX3DnYrgr8ordkaDG5tVnh73DRCUpBI2envd7OiMP7rjVaOGOiIbVJE7I/fnBqYUw1L9EK20q1eowvwWqQa0mZwJU7ukN3R9lg+FLe0dv2JKw92qumJPmV1WhoGQ6vXyJklBMnatLCPFm+Kyn3pqbhaqRh5EkUBh8L1eT2LPTjWAjNmSYKzIqcyK+R6Nl6Q0EJLyp0mWvggMxZ2sFEPg3MvVbljecsr8rsqBPn4qi1EgbHpS6emG1tvcFGtK7Fm8omI/VrN2KE8wL+wz3E5ZWixzMrHS+fOqroav0bKiKMZUzziGK+KFistLiJEDIYfZD5LBY8Td3FYj7PRAuD80Hb5QQ3xGdnm/hksw5nXF06zCOknzHPRJ6JqeppaEcJHSMM8CUozQCZLYD4PWvPGC0MeqX83flpcGiujFOhIPL0ivd1n9KO6twNBupuKkmDqnc+vqGVqtWxBFAqgGO9YxfJ1Wf7N1RUL+DZ/WD72OJM7pqvhRgvuznk0wp7OPBlJldE6Y0j26XfgMLp5DS0Uv28VYLy6lVzuKbg8gdKHYbHIJFOgCRjF7KxjiVWmnvo3C4dQ5zk2fZXjMNkC4B1Kp0RA3aEJArtPh9YHAhandkfHnrfFx3VwMM8pzN/fCeKIAE08wewvuDrcQzqnwyeSuQ1tJzN4dBcLAD9RXo9fDUqPLkIC5yQm9Zt6GeBHN20v0U3fPQnS5jzuEweFQ18VmlcOBQJFNjvg9jcEggRU5ah4EpGtcjtkCZR/9kgfz91oW618enXZBVxGULSFWlh3x/DpA8C/RPAbXdJVHA3wUhc7o1PgsWAxfk/uImNv3muOrBygJniCtrohHMT7IWMRhTp+DjPWRW2Y04HogDCac9k6YzKJD73DJnEk/uIsJF9n8GnSDaypSRxsYTAcgUBiqgVAXVV+Nlxbmrl47amg6TA2WZN47DEstUAWCec6bhoWLghlvD060eI6xA4eCNyscIoenIHPFgXxNBVcGU5e+My8Sw/UiwaCyFLPWNFYFbMjirXlFeN543oPgc+jWuOQJ5jkLN2sTMVnkT4lz3JOeOzOEeuwppFscRGWjtBNvBXZG7M0OyHFFll8FBOZ8wIpKnHZe719MgwT90U10p8fsyCJ8jnQygnkaCLjXHHdJUBcZ11TTcMnl5oRlEOX2GGQMlsumlmKDlEAAJOwwMOVXcfHr6kVcYzlRwqQic8XBqN+KJ5gnA2TxKFoW1eaOpWPg1vUWXS6fTvzL7LtQ/fi8aC+UU4PB6DKbVSmkuDeoBoJNQ1q5qEViP+xe5n3gdcWjKkwNpgoVtk7zAMyeHzxHpgxG6OYJJl4y0QhTnC3PlXPiTszGpEu+5GIMCcWEtSVCNaevxHUEFaEYTp0jAQJ0GB2UkhneQC8xNUBgfTwACQ3VvMcopu0ZuIVDcXFKw4S+a8lbk/FwyCkCuchIMu1zqHXFcDzfOkPNdLjSMC3MiwMJxuNMSUQPpYF0mbwYiq0/klF6TLgoeycyr4g6tsRbIeOSpHy1QWRJJBT2vbgtfQoCRKtgxYxfcZ57pKDRNQ0F+DYXWRMn3vU4lNgZxzJ0vIcvFEi0Il/S7eEdDh1qIsGcjdox6XDhcif0o/79JUBsSbSWLiNjKJvxYjF3MUtxMRrYT8gc9oWZS3E6Y2qXkZfUwwXFIcrG0RUP9lpgN29QC4T6niFhj1ZkVTOn1A0NVrH3h/oCIPBhavKTC7Qww72fdH42Qv+Lhh6YebLqNkYwj+qKikO1e3/g8syyO/b6Uvn0UKoJ5CRrOP1ikBN3saGh6uqNUvG9uA59KeSEb+QgRPxIby8Azs0uBS4e36F9KyvGebtXtEAAJBwoEjZwLvxHH7nShirULyqrl47i3qG9gZE0J8KrRu+wtCoDVUvgrayJs8qV2YmofWM9wQXXt/zBkXQajdDu2Du7SPuLwc5UPMGY54Vk/HmZUx5t6MTGvK5cojvgU6Jm6yTBC2zEr+NAsGtSo57wDOkNQuAKQmGPUmKZQIj0Sl5h34ryL75VdwMlsm4MmCpkdijmCnqOEtGicsX4ytNwWkLZDUmgDqkcCQd4sUxxMUaZOVOCTZXd76sdVUS8OxAbQBpqiqb+ltm34vHQ1jgc2zP3TS9I6P0mRrc2ykJVXcwrEikShL+5HJhcfRRBKh3ssvTnCOY8HOOh4yFrSH1FGqtwVEslUj0GFxdN16+qtGUM6pI84CZzQUcl00+CHNVYDIasGIFImASCTZhP+ml3Vke2Lhh/4t9UNlrVwh/30PI1FpTGXG806KNfskGWLKBvJJJLftuiljDAAYiDEdoJ1AlL0u1C++8q/FkCVkq1eReLrHUy4d8emGfMlrfG1w+KtqszI7EA2/a8gGwkHUcquwSFRcnx3CDzvVdgOIh7E06ZfFIJu5N2OM46Tj2dhKXGbUQ0kRYIqv0EXYiPIMoES2m4cSumMYBEWTX9HMPiEc25ZE0msm+2mtRILLS0eXnl3YIkQqL+tHcgExZFjFefRTDL64DidKIS+b8XiZbWk/UDf7qL4eCsUbBU/AbRCTfxOkhYzwifkYoGgDVcTQMBv7PTAGFBlix/w5JLUMD9rML9hIeODKt+IqQrlG+lKCRbdU7lz1TY9UcuFlI8NnBTlvUcfi0X1c9s8JS9Bu2KEkiwtrhj0rPmxQ6IyeJMcE4CAYOZtXnz+wVJaJrFFl/jvOrM/JF8lI7rfiI3OKjf3kk60cPbaRcgEe/TDbL2TgtJOM8sMJ0Ji5EPLcgZbntC/sRdxIUydeUFBWVgKxVzgLC532kFwmG+0RByYWrcM4PF0GM6nxlzzMs2NxB8+tyxARApJ8tBszTZGfGwaag2/bEfgCvgYF5ATyZogrILidWodbXmqsKzjzggc7Md+K2QB/Mkwr291QmEen6ehc0/VaZ+FliSclaKXQ2B8d1ais9PuIl8+3b6eJ7yK/cxBhK5zWaVDYZodvi8+MNBfD+puduMajL1JPmSUkSSloDuK2v6fvXVtjQaQl0VA0WDa6PB+9EF3W7+owiHHP8rnsDUhMwTErjLcJDJcT85Bnrdq+zQBRmdgqZDKwlJhg0nQxMlu0a4Z3UWtUUSxRj96SQQNjqB8LzZPwxU7br6/lBMIDAWFq4XCHk8P4LvtzBXnp/CJknUwZ28ljYDB8UgXIZRuINGMcvTaXiRIAWe8WwJbJ3TpEhZVoAGfpuLTO+k+VjrBQK94n5fdWPPdIaHs0w2cZV3hfXhNYRRJ9zYMR9xwZWnfplzT7eNBHthak4yjGACcdBSHcJioA9lSVgyiV2tv6Gc8NpjfZNIAPTdxUEBdGtakwJBV07lebvbneXDYXPe7bbPGO9Y6zt6abbnErHK/S7ngVByEcyBWiD4rjO//RuNYMoH4qDs1lLgtqxFiXESsRNJQOCLVhN1hbpemHoLEzSFuXOUONaUWgZJDppBsySfn7cACDq22+0zfPnmCStsCEAgXDwp7yaq+fPaW/AoAoA4INR8YKTK01DUPD89mXiniBYUshGIxIFkyxaDiL8u1H/LNYhebnaLJ48Y/WhN0UlagQD+hic6ONaZ/r/gh9jKQEiVBBARuzdcDIRCWes5VoYv+YIoH6V+yCCCyRUp3EKSzuQl1SAlIFj8hlUBgQtccheXtRZASMMCpo4GsoGk2BsFuwyHAEiABgA3NzcNIFBAnPcjLdf4jl4XN3jS/bCYJJiJxxtcBVkU0IgUZEE0xouXkuXJoIJ0qqbfGHdm8TpvsjhZm2cSZgEBx247hMK51wnoobClJ0SrM5DRdSPKJp32oqNBfcGK79ehQJYgT8ergjMOKZd9y3e6UkBuvLgolKyxVRqRp9oiPAbdC+pRZSJ/MwMItNYiNHgRivljq5/9XpOsNPyDEKbWV97lNZZ8USFWzvoRiBQOIG6gqN934l9fMOZnqoYc0sC3LLxM0BSLlyQBykDoWYSgVIX68j9dLhB4ZXSWjsBeCtwhnBC8NtClzRfV/vt+s3nYbPb7TVWoj1zSB6LxvO+0iTSr3y/hgRCO1WQRTo4xgYDGgmg0UnFQaovELQSyajUlHcEbZcpPomRfnnt0EoFAZgEBoh8IhULb6QW7ideXPTDPK5Z9/c3cOy2zvNS94vj3p1iZjPPjuCMWV/HbgENSpN2+eFfqgcBr17kiowvZEPdik0EGgjMfCOBx+M56P900AmH/8o5evOaqc6vM8J5xJiDhfRDxkGLh6Z/c15qOgyw4EAd7m4w40i7blTIQCM+LjVqlvHbiepfU9eGPBvoKrflvf9MoC4sbPvEdvbgSJlL9TXIxsogyQla5TzyeS6p1WqIlU8qqLHxScBG3UNdzef3QO0FZ5Lkti+9jm6p2AsfMh5fUsBUkAjIx1pJfIxbghLhZ1hWy/o3wHb3IbBNpTpCIIOE5eyxXOGWFIyqYyyGBh+lW9aoFm+GiLiSC1SD4GgRdUWkSBPnLOuEI3Hiy4GholYUKT4hN/ccLWSye7ps0kebpiuL7OyoQp3rxmrJulEMaUsonJRo5hSO4pOpaKppwglLb82JK2zDl7vDCLqoS6W8thlL1Wh29eBU/+MciXpHjiQWikhM9CrJNiEyKNHVn5PQTEAfqReZQN5lkqY3WOapi30TlQVEXjteRdCUGpl7hSaKwreUXqTfkJR29KrWJRC6s6SwQlWqAKKp5KcM4GKWc6zxMw7hs90InsCrNWYyGjUdrivCBfxepqTTYUUwSsuzVB+/75t5/wdHpy9pE696TtJGKEX7dDf54UOTly/lg6GEqZrhtLrLghCNTWO+DqCuS0ZhN/0IgLA5efc1mnHzMQXYxnVTxqtRJUDrGNpIQ6zFMvyzt32VKeUQcSE7k6IKCUyfBBvytIso3ptrwnGjDWhOnFxY/jd4GCBB8ouzolU7Afhad5IaacCcvGTcaZJtLIQ4wyL0Y4zJy50W15qVwzZNyux4VslJ0HV7UG4tPxWAv/w2AoOnSoFP9Z4xbXqylqlANNygUJRgiRxcvDcHpCkqZzLT9cq96af9q3jaoxDdWjubK5xcCgefoyRsBQQgr61WE9MI20UTUFTMN8XwatV4EIBAyh1IeCZK6sN+5p+MVfS70aHjpileKL5IIRPT+pPZbAKHkjfuekScXt3P5C+di5JOZpPCXdCwhWz4aJj1Mo/gezb+fU6zeEQoi3Ql0SDFuPl+kI5ChzLHWFwipsqOXoNlZywjm8Kii3TKNB0IDhJQv6pcvEwcDIJSXNDaK1WQAXzXJVfHHcpwZeWlBq+ItgFDwLBh3EvIhMov67fBp3YKLotSm1XVAOKpyDXlmiImDbMZJJeZLXdAw6C+iz6pQ2yPqeDseCJe5u7jQ2IkaSvbrdfTKVca9qPpfLtYKPgTwyKV/jdbqwHzRQp1RjB6mbGHY5AVAELpKCAd91netVNvVPAONDvxLGooMFPU3OBqUlXclE6l8DTppwqstZJXyWiYXaZRjkeeMXJQZsFRSJkJIwZ36jaVKiSDU2VhuuvK8Yu6/GRCUHb2qi3VFftn4s1mIYFbJy5MYYti3ZCHVbw2EKKW81yzcSEwEHNTWSzwwEo8ihF9NprX7F4Bw6Pd9AyAo2Z8TD/uLw9T49Z7sKinGmgaCqIwacZDoQmjJKLMIC/Y/5PJi9XAzvHyvPU5WZkq3JZ8NH5ALomYHQnVtINTc+zoKnkLuQF8WYkM8jctuop6AWHzJSYik+bnX+roz4I6SNAchYhFf579fTidJ/KhQU+SkjirhzZxoqQ9c8Pu+ERAydforf8wtaxNNdFFIxVQbAGjSwhevFDYbOQTuiIcJK1qGhbQovPfRvaCxbaDO9pvhg5GKdiy2G0S/b/YmVkOq0xWj0fpBs5Q00ZfMeWo09mgpHK1CuCncz5jDGRU7ZBcyXdRf7v1xKRAsTbxiKuTD35NJLmqx71MqaJW+CRD4E93ry8ZmI2UXZ+eJyXFBvSYcnKY8LYrQFW3ITVMXlna6qHXFJhaKBEFZ5i1AIvpg7qbFyeJ2t5mKo7fWxoHFd/S6U5pI5bIIZrWuyANBq2xHjrZ8L9Ga4/veL8k7orDYVS6U+SuWZRppFNeJ6BpVTne+rC6D4Pdthaq1Op2ksXO4GIViYTRHrtmF3mT4FvHEGvUzikARvuK1G3KZ72KVP9dfWKlCSFkjOh2omFedL7qco58q0/9aEkGjyqcj5ZRnIyvRAcFLlD8+iBsJDa+Jqe9pjoO6kHoxEDBLePKSj4UXgBCP00lNtXKpjm6ypLhEwtcOyN4ECIIqb+lMpPIy89vTe3XVvejlgquTBdVA2gtBzW4oHMbiagASbuc1bJPwLEBIV1NkvIQwumFP0yFRKl9G8SZAqG2u8q7S476wvoTYn4Woe9Frza5CWjpY2BEkYIluIahZyLOkZZBzYVtGk0pb+/eS+6lUF++fXj7DLhTJReYi+V8yY2bJl5G80dHAa3ACr8ibSIv07QNfYyrTvBpd4lQmn62uPh4N3xz0CeHlgcQE15lY8n6yEjKy2r/7CFLC56CKPEoyS1YOtITxquxUFY7Zm674iD7rbYCgOQIuz3rk35OUHSWUfvASQuZspMbZOGgoQ7lOqR3kELKylgD6cGlraFJ2SSv2mLQiAmpLtVk5Jiul+o60J2Wqnpxg83joQ+PcjnD0awNByZIdxKCx04W8YiIVpOO0rNyf0RTS6RwMsJdKQtr1Yv+KQ7mBlCqJTm6pRVvPELH9R3dJaK+VH1GRFflp3pde8GFqY85tqcpiX/ZPwAI0jaFvF7uGQ8+7QjpDOdLfejvXYx9VVl5YTE2qhEEkIEQiwXOq1FpWPuwvHDEQlO0CKjqiuYGlSoRN5H5PbSOnsoRGTjDa1jttazIqAfVhaunskN6hOOomx45PtA9W2Tcoc9vzUtIVyzcCAv9YGVGUGlnmTi/1dBIhYl+8mJlZsgaQyZuYvUA/TpJmwSLskZjLjfHCW3WO3HA1sM9elAjt6eL+kjSXUQyB1pREncqjuxtimjZFE9rAwdTQD422lmus1EzN0a8KhEpMKfmLwuPueEuTg1wd7Sa3zwia1RCPTZKVitavLqhu0J8x8DzPGbaXpD2hZ6qffcNK6FjpY79K2u/RFQ4CogtTy8ZaX43VQeKqOuPcTdNPcWqWhSP4MshUJ9gVeEX+sYTuwPYruB6HxY3p7gjpSsi6hKVuAuyyoesST2bVt+YulrdtYF1HroCd2Ro6qRQjBYolcZNSq1h2E8Pu8qKuWL4JEDQdvYiY9ZhdSFSmEww8fRNH9+hJvgzoKRcu6d/s0niVUW5nweU8WrDT0nAeGWdWenMa3ftLmloXcsDjdG/oV9cVHS4ZiLygiFYffTtUpcANpJL64bD40ZIG8bk3EdxeLmkMTiWgqCJYQhWtiYKrk80r9TMzQ0onVFdWFjnXkk1UxYe8RRUyeP7BV4ePDWSlIjR2flP33PXAOi/IJHnv5POWgxps/xDopHsyp/WV/rCc2+2enc1CAABHia8LBEtTeVdOvLskokKlSqFJ5Q5fgKo8XTlDKLgubUw8LaI1TecVV4TEpJJIdJImTG0e9Z4N2/yqEdioHIUQz/E2QJB4RTIrPX22rmipMtHvhltdLXMyRhzmY8IAjErLnhXzUbC6jBNSAYy4wE+gEjnRl9WLnaXVhKafBCZ2PdrtWAoA8IX6XWsaDX3NK0FX7BuhLi242om1o4Z2Q01QIobVMqfOkG8D2kj5CtEADKPMnpfjwIQCXu2Ya0UBQNJnBi1v9oEmcFBW7DsGlr1g7tBzlAYPmi3wKHEv2JLu9Qi+DGvd9FcwzulwgoTLLIqvvXZEC1Ma2t9d66wN9BgG3AbRV+Whjhjg+zxq63XDpSyATzdQueDYgquRGNcjzwWfJLtiEHZXFMhhMeoVDs3r/gEXdAVCLwbFAjd5/ygIv+zUClXPUb38lXWENGEjFSJF0tukHQtDPrvfpVqLDqP8kc5tDoYg1hczYbQjJf4YlQT/gRVreEFSLKwVRSg5HVMahzuaEAOJRQ8QekWe+BpElCTtq0mX1Q4hzYMEnsdP3D7KgQxfYZLwR88blM5583GHT30bRXEcRZNJzWmhcNnDx5l9UXWY5mXj5Dh91CGdtDWGhWZCCwPcRl3c7UxpEllR2k+czjreVjYfi3YI91IXzMm3dM/RXTrjl4RTC8gMWgYuV9CftP+6pGpid7FCJjwr/D+Ns0MOeSUXvxo6d1XwT14on0S9Jl9RIrSafJZdvqAv3QCEuR4LRaeA2HlZcYNZWFz85F8XCB9zSK3urfeCqgHCu+NAbNp5sg0QfkIYoDzIX1g01QDh08PgZHNU2qzuowYIX3CAmWiFlyalGCB8EWGAVt2t5JiKLivOaIDwaUeGfrV/xIMcCGIbIPw02iHEEtcskF0q6fnBcGCAsBoEsrJtDUsD2XM5raa0fxYgkM84slcYp473z9AHNXQQY6JdZttGIvwEw0qiJpxcESYQZh+HSFodCDVIxHhs+F92hCFzBh+1sfEfTD9YEwhELh7wE41ckx7RxManH+5YWBcIiWOGIrduXqXnrwOEg9DpxoweBoTY9k8lEXwDBDE31sFAYvIhxcGKQMjsn1ZFUGkNkJlKMyQK2/65gAAWuWeA0KWksqyCD3oorAqESpUt/lPaDzSe3KKlGj428bHOZU/qZPGfCAIsqQACyhP7owuDNYFg2eG1e1w03C8zumyGJrHpkojkL6Mj2PEv4ccYb88sQkJD+1qrlHwCEBhfw5qhKNVL0iO+EBCg2ejPOsrsMyHASAQzDBDMMEAwwwDBjK8JBBpZRswSfiYgNKbUK/pcivZaha5j50s1d3IwQHjlIW5bsK1e7IqlV0iihrlZWyqQtnS7AcILPdK0UpEP1aZ8bYGoZb1gWeUqGhcaxKpq2cBs+i/JHIAOf74/MyWNGCDMfE1Q/Q18CT7W0CqhPDMErqaDMsrLkAW17I5HJ4B61/kRG3OeFL1O51Wj0pwgJba7SZraxRYQ1dpKTMRIhLlBrD4WDMcCbyFUOKNeyVhqrkaw8M/sYnKw270jdiZAwRAFQuk+uw2hvsWCleQlDWyvWa1YbMh5vA5Gbi8hBgjzWsuxziJYm98n2A80HjYjCZ2QzK4qCMjyok6Q+IrGPbSpxYyClVCv4BdfU0X6OmxqF/t5Ht5rjzSovut/BbGwduMO7K9Au2+fSIpdmKD1ZGwPemnEx+PcJHEsTudiuXRWKipDXECh5wORvnQMyJzaueF1oFQxoMsrrfGLpS2wyR/RotKFFjmZAcKEFG8EAGmKB1nxtdNm/eEikq6ejNeWVu589xUo60OaAFvxQLnW/tUT2tSlq1tc0KuWdEOTplFHKZqt/cQYWXnsKnfSb7Z3lDZp6yQJsY621CumsyKwimxXt7L7FlHe+s8MBKwk1/S8wL0T2NEfmrdWlMKra/ro2FkmqY9kWIsKu3tzmltJoq4ITfOrFA4kqH6d2l0DPCK03Gs/R4F1jJsl47+JtX492siaWMmddAEi2sRRypm0DME232/TAIEVXW7braEU9ttXii8zpQE8/S5qPk6iJtqX0gSpvBlhhQOJQyqgHYrXXgJKXSb/tFH6RLR3kp3hZRK7VfrhkxLaNpX0XxlTJZrPb9mEVA5Q1LY3BB93SKBtACPKXxDecGA1PpsHsvAnmV0YIHSNqo5BJzbvYPPZmf8LkxBRiNmBQQMN+ikro+yhslDj391rDAIfVOXOZWuAVrC07Br2d4xZpx7ofzHVOeCMwELZ12C0ZO1WbydGRoO2TQcjNKG8Afumj9880SOjuU+8Dyjke2gL8gdYYdsLGNBISG8d66FAGeW0sZabnxgg9MXZu/OTbVLiXWNJ8LvQuYYVgzTRIIXdnznwaUbbsh/zAHLK/+TD370AvyB3Yz4Gw+PCR5v/hFYlrJDnXHuoK7I+70cXW3YdWfNO+MTvJqZAAd0VVjWhFmkO36R/qOmRgXee4NexO9eRmQbwCd65hxfAXlmY2IdmaoG/d2nPAfjCkd16PtsQ+tpAwCZasBynLqwZNykT2fAHBwpV3yLTFDKMpMwsDKhwtmB9aCYAVBIXO34k2IdjrwCCxaxK+HkShT5aqtCxO8ZP8LwIWQkzqrOEUQo9GGEqWL40cKEhWsSmphPCdg/+3qC2gnOI3Ufs5UzXAWThnYPowWJYJAXeifaD8HMXbx2tZfxC95PSAIGtb1xnbUcNZGhQx4ZzNGx4AJsJdTAEPIsup08bEwJO8O93JbU+vVMt9GuwhpInhKYM9OdJeyh5UP4e2x2FsBJlis0qclQe/WNLYsS4o5ltYLNvAhThm9h8CD6KjyCYQPzg10ukQ7ERLMVBwOYoQ4RoQp8qJWFzXdLcelbi0x+DTxSzZq3Y9BH6U/bkAMFTF95b2GhyaVaAFZbQlUBbD78NL/Muw0Znbd91wp8uzAoJBhMVJw/kSoR6qX0L2/5UUh2QpB42g8f6NSmzNfC/AAcgIE6ZhWcU5ZFJUib0r2WD3jxs7ojOTYuf0F6JEfRmQxyUGWqrqUdlCmVL/eM13GRZ4VEDQKclcxL8SWIbIDAVIenPCQ/XOUDLIWhbEuOOR5GLnyYeayhClyLuuIaIbxgJlMExUEkeNwachW2fjaxGEcMWpfnERrW12b4MpfROqCqBq+mdyJ87YRLgoYZ31LVOLgmFqY99Y7K2Kck1NpHBu2Y3TFiP1ZYmyUi8sIXdVwaCl/Knu8XQgPpVQbpPI4YGpAJPVB8Le82iwPZgE0Ao6YpDEn7UWvIp44epldK6vqmSCavWtgL/PUCJQMkimCOPeckVsNuCZU+aJgsnutiAVdQ82BwE/4y3F1GpQMUJIDrs+YjIAKFPjE86oyFGVNB3E3etDgmz42ERE3py0OVPu+Wi3Sr5wpSUREyG3WZhfWCzF1nnUMTtHuPx0DGIeHokXSPqBoHEo7QT/01opQ7HBHU9Bsd+VQkCLTr237NwRgt1njvAV0RIq8oSHgjJ5+ES1lYWSSdJqevxiFrdddsvHOER0BZPKBWilonu/Yak9wZ3TGUkEMZ3eHB7JQmFVWs2dBv9UBWJA0sed1Vv0cvs3TJcJkgedYAlFnpE4LcISJ+cOul27aEM6G6laNQIqp2wW7/Dm+VunULfSAQqcuG4TVtSH89kigaUx39p9X32QdiBhgGhJ5h9njcoUL0PeJssQ+8mvn3Yvu1e3OOPEgaEot2+KMfDrtHXqbFhEBmoCHptcAvVLG7pN+lBQHrfmW9zQCBMg6BP1QIBGiAfnagWzidizEdUyKinoaT7HPZXRB3RTCPIuvAR8EWiwpU0LWsrJulbXZEuScHFDVHr/Lbne4EJoJfDk/2WUx5p4ENEsUHK5hNctbbXWdjaMPBXvz0a4N9xjn3X6JHRcVdw1lDFE4zPttHGiSIXpBHVFVmrNiYCm0fL2PmUGiA0K0IN8Qz/CfszRakfySc1/Q8a4Bar0emhSE0y8ODhiX2MhR7a2PgRTTV0Qt/ZlOCJ8aAJsdPp7SkDqYLEdkEnh02fIouAJj1hdglhcSsleplxz5KkamxL+k2goMJGMUGjBwBalnukO/DrEfo9kxIrauIp5zT8GHIdgMi/F/RfoEBmtOAmB/if3elU0PYEIe09CaK4UZ9i5iFqfbgJ1dWQ4ckpV0Opg4a1AQpP1LwZNwiHCPt/ExaicmKYa34EZC92yGEsotV8K7AKGYFpwxawDsU++hgt+GaYZey20KnJ6KYoYJKNC6qJEjwnaPAdveHwtlVh2ltP++mMGxqpfYhPomFqjKEJUqYWcPFgTQxJGmInZmiPl5UB/Q32MLRAkIgKFylD2qsXOunFyOqH7GVjx+PmRzmSxazNppt7UP4SvACwTgA4wGJnw+QYPknJSAudY3hJ/KYT/je5paglJ9qIHbLqA0pUF42Eg9IXsf+LlwaUScKzhWAQFtwRoReCh6BfSEAx/kz+R2v1Fkbo0ysTSuShmU36qFJ2jNKjGxukhvjNCO0A/JcLdTYCFkBUy/24nWtstn5kjgDSBKT49EfXtK83aXu4X1+jRzFmsqRT3ljcSkFuPeo7ghmbb6LHsGhPd/REgRvxmkMbfgCVMK7BVkUzJMFnAQYcPVFHp0TaI2huPfxkuuL6MYsQVw5uYRocbscQllL6f+gENMEP/i1ug1Ui/5fwdxb3DGWMadUZ/Fsmx66W0GwVBm14zBUjgR9BWQyIkO50ffqR39Y27ObBFf0DJbEtPwgt+te4+SZGldDbolEJaYwBzEkbEAX6B06Nd0bp85KFvNOJqEedXQi/YHHTGSDQbpNL8h9mBbfTv55KOXWm/3kt5Sppr9e7NQvxf6W/Zz170A4Qbqomo+RPtm1iFsfasqbI8ZdNt1UuzKz9VMwxQL2cpEjfq7Kimir4J1JJ3X0hoPVO6OuNZffbrgk2n67UTAX2IrlvP/i9awPM3VFJSn7BaZZWmaCHjAamWKRL3+JuDt1p9ifLjrI+bodEe2bT3xWnUeTaZSVt1jbWw5UYiWB/7eadyX8xZYTGInyxdEgDhCUx2ddgTYZgYUDgWkFMEuzPigPQEF00DdFqJSYb+ucd942BGtlfDwf2/wM/TQfYOkE6VgAAAABJRU5ErkJggg==";
const LOGO_ROXO="data:image/png;base64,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";
const FONTE_DESDE="'Great Vibes','Snell Roundhand','Apple Chancery',Georgia,serif";
if(typeof document!=="undefined"&&!document.getElementById("fonte-desde-1996")){
  const l=document.createElement("link");l.id="fonte-desde-1996";l.rel="stylesheet";
  l.href="https://fonts.googleapis.com/css2?family=Great+Vibes&display=swap";document.head.appendChild(l);
}
function LogoIntegra({cor="dourado",altura=62,style={}}){
  return <img src={cor==="roxo"?LOGO_ROXO:cor==="cinza"?LOGO_CINZA:LOGO_DOURADO} alt="Íntegra Clínica Odontológica" style={{height:altura,width:"auto",display:"block",...style}}/>;
}
function DesdeManuscrito({cor=GOLD_LIGHT,tamanho=22,style={}}){
  return <span style={{fontFamily:FONTE_DESDE,fontStyle:"italic",fontSize:tamanho,lineHeight:1,color:cor,whiteSpace:"nowrap",...style}}>Desde 1996</span>;
}
const GOLD_PALE = "#F5EED8", CREAM = "#FDFAF4", BORDER = "#E8DCC8", PURPLE = "#5B2D6E", PURPLE_LIGHT = "#7B4D8E", PURPLE_BORDER = "#D4C0DE";
const NEUTRO = "#5C5850", NEUTRO_LIGHT = "#7A7568", NEUTRO_PALE = "#E9E7E1";

const fmt = v => "R$ " + (v||0).toLocaleString("pt-BR", {minimumFractionDigits:2, maximumFractionDigits:2});
const fmt2 = fmt; // usada na calculadora (P3), onde não havia definição local
const PARTICULAS_NOME = new Set(["de","da","do","das","dos","e"]);
function formatarNomeProprio(str) {
  if(!str) return str;
  return str.toLowerCase().split(" ").map((palavra,i) => {
    if(!palavra) return palavra;
    if(i>0 && PARTICULAS_NOME.has(palavra)) return palavra;
    return palavra.charAt(0).toUpperCase()+palavra.slice(1);
  }).join(" ");
}
function maskTelefone(v) {
  let d = String(v||"").replace(/\D/g,"");
  if(d.length===0) return "";
  if(d.length<=2) return "("+d;
  if(d.length<=6) return "("+d.slice(0,2)+") "+d.slice(2);
  if(d.length<=10) return "("+d.slice(0,2)+") "+d.slice(2,7)+"-"+d.slice(7);
  if(d.length===11) return "("+d.slice(0,2)+") "+d.slice(2,7)+"-"+d.slice(7,11);
  return "+"+d.slice(0,d.length-11)+" ("+d.slice(-11,-9)+") "+d.slice(-9,-5)+"-"+d.slice(-5);
}


// ─── COMPONENTES COMUNS ───────────────────────────
function Header() {
  return (
    <div style={{background:"linear-gradient(135deg,#3D1F4E 0%,#2A1538 100%)", padding:"12px 20px", display:"flex", alignItems:"center", justifyContent:"flex-start", gap:"clamp(10px,2.2vw,16px)"}}>
      <LogoIntegra cor="cinza" altura="clamp(46px,10vw,62px)"/>
      <div style={{width:1,height:"clamp(26px,5.5vw,34px)",background:GOLD,opacity:0.7,flexShrink:0}}/>
      <DesdeManuscrito tamanho="clamp(17px,3.6vw,22px)"/>
    </div>
  );
}

function Card({children, style={}}) {
  return <div style={{background:"#fff", border:"1px solid "+BORDER, borderRadius:4, padding:20, marginBottom:14, ...style}}>{children}</div>;
}

function SectionTitle({children}) {
  return (
    <div style={{display:"flex", alignItems:"center", gap:10, marginBottom:14}}>
      <span style={{fontSize:9, letterSpacing:2.5, textTransform:"uppercase", color:GOLD_DARK, fontWeight:700, whiteSpace:"nowrap"}}>{children}</span>
      <div style={{flex:1, height:1, background:BORDER}}/>
    </div>
  );
}

function Field({label, children}) {
  return (
    <div style={{display:"flex", flexDirection:"column", gap:4}}>
      <label style={{fontSize:9, letterSpacing:2, textTransform:"uppercase", color:GOLD_DARK, fontWeight:600}}>{label}</label>
      {children}
    </div>
  );
}

const inp = {width:"100%", padding:"10px 12px", border:"1px solid "+BORDER, borderRadius:2, fontSize:13, color:"#1C1410", background:"#fff", outline:"2px solid transparent", fontFamily:"inherit"};
const sel = {...inp, cursor:"pointer"};

// ─── PARTE 1: DADOS DO PACIENTE ───────────────────
const EQUIPE = [
  {nome:"Dr. Arthur A. Cheade",            area:"Ortodontia e DTM"},
  {nome:"Dra. Rosana Maria Arioli",        area:"Ortodontia"},
  {nome:"Dr. Artur Breno W. Alécio",       area:"Implantodontia"},
  {nome:"Dra. Deborah S. R. da Cunha",     area:"Periodontia"},
  {nome:"Dra. Maria Juliete F. de Souza",  area:"Clínica Geral"},
  {nome:"Dr. Gustavo Zanatta Brandeburgo", area:"Prótese Dentária"},
  {nome:"Dra. Maria Clara S. Lisboa",      area:"Implantodontia e Periodontia"},
  {nome:"Dr. José Adilson Marchetto",      area:"Endodontia e Cirurgia"},
  {nome:"Dra. Estefany Rodrigues dos Santos", area:"Clínica Geral, Endodontia, Estomatologia e Estética"},
];

function formatCpf(v) {
  const d = v.replace(/\D/g,"").slice(0,11);
  return d.replace(/(\d{3})(\d)/,"$1.$2").replace(/(\d{3})(\d)/,"$1.$2").replace(/(\d{3})(\d{1,2})$/,"$1-$2");
}

// ─── ANAMNESE — utilitário compartilhado (Dados do Paciente + Relatório) ──
const ANAMNESE_LABELS = {
  genero: "Gênero",
  profissao: "Profissão / Ocupação",
  queixa: "Queixa principal",
  alergia: "Alergia a medicamento/material",
  medicamento: "Uso de medicamento atual",
  condicoes: "Doença pré-existente",
  denteAusente: "Dente(s) ausente(s)",
  gravida: "Gestante",
  comoConheceu: "Como conheceu a clínica",
  relatoLivre: "Relato livre",
  bruxismo: "Bruxismo",
  sintomasDtm: "Sintomas de DTM",
  aparelhoAnterior: "Uso de aparelho anterior",
};
function formatarAnamnese(an) {
  if(!an) return [];
  const linhas = [];
  const add = (label, valor) => { if(valor && String(valor).trim()) linhas.push({label, valor:String(valor).trim()}); };
  const comDetalhe = (campo, detalheCampo, label) => {
    let v = an[campo];
    if(!v) return;
    if(detalheCampo && an[detalheCampo]) v += " — " + an[detalheCampo];
    add(label, v);
  };
  if(an.queixa&&an.queixa.length) add(ANAMNESE_LABELS.queixa, an.queixa.join(", ")+(an.queixaOutro?" — "+an.queixaOutro:""));
  add(ANAMNESE_LABELS.profissao, an.profissao);
  comDetalhe("alergia","alergiaQual",ANAMNESE_LABELS.alergia);
  comDetalhe("medicamento","medicamentoQual",ANAMNESE_LABELS.medicamento);
  if(an.condicoes&&an.condicoes.length) {
    const listaCondicoes = an.condicoes.length===1 && an.condicoes[0]==="Nenhuma dessas" ? "Nenhuma" : an.condicoes.join(", ");
    add(ANAMNESE_LABELS.condicoes, listaCondicoes+(an.condicoesDetalhe?" — "+an.condicoesDetalhe:""));
  }
  comDetalhe("denteAusente","denteAusenteQuais",ANAMNESE_LABELS.denteAusente);
  add(ANAMNESE_LABELS.gravida, an.gravida);
  comDetalhe("comoConheceu","comoConheceuOutro",ANAMNESE_LABELS.comoConheceu);
  add(ANAMNESE_LABELS.relatoLivre, an.relatoLivre);
  add(ANAMNESE_LABELS.bruxismo, an.bruxismo);
  if(an.sintomasDtm&&an.sintomasDtm.length) {
    const listaSintomas = an.sintomasDtm.length===1 && an.sintomasDtm[0]==="Nenhum desses" ? "Nenhum" : an.sintomasDtm.join(", ");
    add(ANAMNESE_LABELS.sintomasDtm, listaSintomas+(an.sintomasDtmOutro?" — "+an.sintomasDtmOutro:""));
  }
  if(an.aparelhoAnterior) add(ANAMNESE_LABELS.aparelhoAnterior, an.aparelhoAnterior+(an.aparelhoTempo?" — "+an.aparelhoTempo:""));
  return linhas;
}
// Exibição compacta reaproveitando o padrão já usado no cabeçalho do relatório
// (rótulo pequeno em caixa alta acima, valor abaixo). Grid auto-preenchível:
// respostas curtas (Sim/Não) ocupam pouco espaço e ficam lado a lado; respostas
// longas naturalmente ocupam sua própria célula sem esticar a página.
function AnamneseCompacta({anamnese}) {
  const linhas = formatarAnamnese(anamnese);
  if(!linhas.length) return null;
  return (
    <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fill, minmax(190px, 1fr))",columnGap:20,rowGap:10}}>
      {linhas.map((l,i)=>(
        <div key={i} style={{minWidth:0}}>
          <div style={{fontSize:9,letterSpacing:1,textTransform:"uppercase",color:GOLD_DARK,fontWeight:700,marginBottom:2}}>{l.label}</div>
          <div style={{fontSize:12,color:"#5C4A2A",lineHeight:1.35,wordBreak:"break-word"}}>{l.valor}</div>
        </div>
      ))}
    </div>
  );
}

function P1({data, setData, onNovoPaciente, onImportarFormulario, equipeGlobal, setEquipeGlobal}) {
  const {nome,cpf,telefone,email,dataNasc,idade,isMinor,respNome,respCpf,dataConsulta,responsavel} = data;

  const equipe = equipeGlobal || EQUIPE;
  const [gerenciandoEquipe, setGerenciandoEquipe] = React.useState(false);
  const [novoMembro, setNovoMembro] = React.useState({nome:"", area:""});
  const [adicionandoMembro, setAdicionandoMembro] = React.useState(false);
  const [showEnviarForm, setShowEnviarForm] = React.useState(false);
  const [showFormRecebidos, setShowFormRecebidos] = React.useState(false);
  const [showAnamnese, setShowAnamnese] = React.useState(false);
  const [linkCopiado, setLinkCopiado] = React.useState(false);
  const [formLinkId, setFormLinkId] = React.useState(novoIdFormulario());
  const [novosFormularios, setNovosFormularios] = React.useState(0);
  // Depois de copiar ou abrir o WhatsApp, o link muda: cada paciente recebe o seu, e o
  // dentista precisa ser escolhido de novo (mesma regra do botão "novo link").
  const gerarNovoLinkFormulario = () => {
    setTimeout(()=>{ setFormLinkId(novoIdFormulario()); setDentistaLinkForm(""); }, 400);
  };
  // Contador de formulários que chegaram e ainda não foram importados (aparece na barra mesmo recolhida).
  React.useEffect(()=>{
    if(!onImportarFormulario) return;
    let ref = null;
    const cb = (snap)=>{ const d = snap.val()||{}; setNovosFormularios(Object.values(d).filter(f=>f && f.status!=="importado").length); };
    onFirebaseReady(()=>{ ref = _fbDb.ref("formularios"); ref.on("value", cb, ()=>{}); });
    return ()=>{ if(ref) ref.off("value", cb); };
  },[]);
  const [espLinkForm, setEspLinkForm] = React.useState("geral");
  const [dentistaLinkForm, setDentistaLinkForm] = React.useState("");

  const salvarEquipe = (novaEquipe) => {
    setEquipeGlobal(novaEquipe);
    try { localStorage.setItem("integra_equipe", JSON.stringify(novaEquipe)); } catch(e){}
    salvarEquipeFirebase(novaEquipe);
  };

  const adicionarMembro = () => {
    if(!novoMembro.nome.trim()) return;
    const novo = {nome:novoMembro.nome.trim(), area:novoMembro.area.trim()||"Clínica Geral"};
    const nova = [...equipe, novo];
    salvarEquipe(nova);
    setNovoMembro({nome:"", area:""});
    setAdicionandoMembro(false);
    set("responsavel", novo.nome);
  };

  const removerMembro = (idx) => {
    const nova = equipe.filter((_,i)=>i!==idx);
    salvarEquipe(nova);
    if(responsavel===equipe[idx].nome) set("responsavel", nova[0]?.nome||"");
  };

  const editarMembro = (idx, campo, valor) => {
    const nova = equipe.map((p,i)=>i===idx?{...p,[campo]:valor}:p);
    salvarEquipe(nova);
    if(campo==="nome" && responsavel===equipe[idx].nome) set("responsavel", valor);
  };

  useEffect(() => {
    if (!dataNasc) { setData(p=>({...p,idade:"",isMinor:false})); return; }
    const nasc = new Date(dataNasc), hoje = new Date();
    let anos = hoje.getFullYear() - nasc.getFullYear();
    const m = hoje.getMonth() - nasc.getMonth();
    if (m < 0 || (m===0 && hoje.getDate()<nasc.getDate())) anos--;
    if (anos>=0 && anos<130) setData(p=>({...p,idade:anos+" anos",isMinor:anos<18}));
    else setData(p=>({...p,idade:"",isMinor:false}));
  }, [dataNasc]);

  useEffect(() => {
    if (!dataConsulta) setData(p=>({...p,dataConsulta:new Date().toISOString().split("T")[0]}));
  }, []);

  const set = (k,v) => setData(p=>({...p,[k]:v}));

  return (
    <div style={{maxWidth:640, margin:"0 auto", padding:"20px 16px 40px"}}>
      <Card>
        <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:6}}>
          <SectionTitle style={{margin:0}}>Dados do Paciente</SectionTitle>
          {onNovoPaciente&&<div style={{display:"flex",gap:6}}>
            <div onClick={()=>{
              const temDados = data.nome && data.nome.trim().length>0;
              if(temDados && !window.confirm("Iniciar novo paciente? Os dados atuais n\u00e3o salvos ser\u00e3o perdidos.")) return;
              onNovoPaciente();
            }} style={{display:"flex",alignItems:"center",gap:5,padding:"6px 14px",background:"#fff",border:"1px solid "+GOLD,borderRadius:4,cursor:"pointer",fontSize:11,fontWeight:600,color:GOLD_DARK}}>
              + Novo
            </div>
            <div onClick={()=>{if(!showEnviarForm){setFormLinkId(novoIdFormulario());setDentistaLinkForm("");}setShowEnviarForm(true);}} style={{display:"flex",alignItems:"center",gap:5,padding:"6px 14px",background:showEnviarForm?"#25D366":"#fff",border:"1px solid "+(showEnviarForm?"#25D366":BORDER),borderRadius:4,cursor:"pointer",fontSize:11,fontWeight:600,color:showEnviarForm?"#fff":"#25D366"}}>
              📱 WhatsApp
            </div>
          </div>}
        </div>
        {/* Painel enviar formulário via WhatsApp */}
        {showEnviarForm&&(
          <div style={{marginBottom:14,padding:"14px 16px",background:"#E8F5E9",border:"1px solid #4CAF50",borderRadius:4}}>
            <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:8}}>
              <div style={{fontSize:12,fontWeight:700,color:"#2E7D32"}}>Enviar formulário via WhatsApp</div>
              <div style={{display:"flex",gap:6}}>
                <div onClick={()=>{setFormLinkId(novoIdFormulario());setDentistaLinkForm("");}} style={{fontSize:10,color:"#2E7D32",cursor:"pointer",padding:"3px 8px",border:"1px solid #4CAF50",borderRadius:20}}>+ Novo link</div>
                <div onClick={()=>setShowEnviarForm(false)} style={{fontSize:10,color:"#9A8060",cursor:"pointer",padding:"3px 8px",border:"1px solid "+BORDER,borderRadius:20}}>✕</div>
              </div>
            </div>
            <div style={{fontSize:11,color:"#5C4A2A",marginBottom:10,lineHeight:1.5}}>O paciente preenche os dados pelo celular e eles aparecem automaticamente aqui.</div>
            <div style={{marginBottom:10}}>
              <div style={{fontSize:10,fontWeight:700,color:"#2E7D32",marginBottom:6,letterSpacing:0.5}}>ESPECIALIDADE DA AVALIAÇÃO</div>
              <div style={{display:"flex",gap:6}}>
                <div onClick={()=>setEspLinkForm("geral")} style={{flex:1,padding:"8px 6px",background:espLinkForm==="geral"?"#4CAF50":"#fff",border:"1px solid "+(espLinkForm==="geral"?"#4CAF50":BORDER),borderRadius:4,cursor:"pointer",fontSize:11,fontWeight:600,color:espLinkForm==="geral"?"#fff":"#5C4A2A",textAlign:"center"}}>Geral</div>
                <div onClick={()=>setEspLinkForm("ortho")} style={{flex:1,padding:"8px 6px",background:espLinkForm==="ortho"?"#4CAF50":"#fff",border:"1px solid "+(espLinkForm==="ortho"?"#4CAF50":BORDER),borderRadius:4,cursor:"pointer",fontSize:11,fontWeight:600,color:espLinkForm==="ortho"?"#fff":"#5C4A2A",textAlign:"center"}}>Ortodontia / DTM</div>
                <div onClick={()=>setEspLinkForm("pessoal")} style={{flex:1,padding:"8px 6px",background:espLinkForm==="pessoal"?"#4CAF50":"#fff",border:"1px solid "+(espLinkForm==="pessoal"?"#4CAF50":BORDER),borderRadius:4,cursor:"pointer",fontSize:11,fontWeight:600,color:espLinkForm==="pessoal"?"#fff":"#5C4A2A",textAlign:"center"}}>Só dados pessoais</div>
              </div>
              {espLinkForm==="pessoal" && <div style={{fontSize:10,color:"#9A8060",marginTop:6}}>Sem perguntas clínicas — pra pacientes que já são da casa, só migrando o cadastro do papel pro digital.</div>}
            </div>
            <div style={{marginBottom:10}}>
              <div style={{fontSize:10,fontWeight:700,color:"#2E7D32",marginBottom:6,letterSpacing:0.5}}>DENTISTA RESPONSÁVEL *</div>
              <select value={dentistaLinkForm} onChange={e=>{setDentistaLinkForm(e.target.value);set("responsavel",e.target.value);}} style={{width:"100%",padding:"9px 10px",border:"1px solid "+(dentistaLinkForm?"#4CAF50":"#E57373"),borderRadius:4,fontSize:12,fontWeight:600,color:"#5C4A2A",background:"#fff",boxSizing:"border-box"}}>
                <option value="">Selecione antes de enviar...</option>
                {equipe.map(m=><option key={m.nome} value={m.nome}>{m.nome}</option>)}
              </select>
              {!dentistaLinkForm && <div style={{fontSize:10,color:"#E57373",marginTop:4}}>Obrigatório — evita enviar o link com o dentista errado.</div>}
            </div>
            {(()=>{
              const link = (typeof window!=="undefined"?window.location.origin:"")+"/f/"+formLinkId+(espLinkForm==="ortho"?"?esp=ortho":espLinkForm==="pessoal"?"?esp=pessoal":"");
              const msg = "Olá! Segue o link para preencher seu cadastro na Íntegra Clínica Odontológica:\n"+link;
              const waLink = "https://wa.me/?text="+encodeURIComponent(msg);
              const liberado = !!dentistaLinkForm;
              return(
                <div style={{display:"flex",flexDirection:"column",gap:8}}>
                  <div style={{padding:"10px 12px",background:"#fff",border:"1px solid "+BORDER,borderRadius:3,fontSize:11,wordBreak:"break-all",color:GOLD_DARK,fontWeight:500}}>{link}</div>
                  <div style={{display:"flex",gap:8,opacity:liberado?1:0.5,pointerEvents:liberado?"auto":"none"}}>
                    <div onClick={()=>{if(!liberado)return;navigator.clipboard.writeText(link);setLinkCopiado(true);setTimeout(()=>setLinkCopiado(false),2000);gerarNovoLinkFormulario();}} style={{flex:1,padding:"10px",background:linkCopiado?"#4CAF50":"#fff",border:"1px solid "+(linkCopiado?"#4CAF50":BORDER),borderRadius:4,cursor:liberado?"pointer":"default",fontSize:11,fontWeight:600,color:linkCopiado?"#fff":"#5C4A2A",textAlign:"center"}}>
                      {linkCopiado?"✓ Copiado!":"📋 Copiar link"}
                    </div>
                    <a href={liberado?waLink:undefined} onClick={()=>{if(liberado)gerarNovoLinkFormulario();}} target="_blank" rel="noopener noreferrer" style={{flex:1,padding:"10px",background:"#25D366",borderRadius:4,fontSize:11,fontWeight:700,color:"#fff",textAlign:"center",textDecoration:"none",display:"block"}}>
                      Abrir WhatsApp
                    </a>
                  </div>
                </div>
              );
            })()}
          </div>
        )}
        {/* Formulários recebidos via WhatsApp — collapsible */}
        {onImportarFormulario&&(
          <div style={{marginBottom:14}}>
            <div onClick={()=>setShowFormRecebidos&&setShowFormRecebidos(!showFormRecebidos)} style={{display:"flex",alignItems:"center",gap:10,cursor:"pointer",padding:"8px 12px",background:showFormRecebidos?"#E8F5E9":"#fff",border:"1px solid "+(showFormRecebidos?"#4CAF50":BORDER),borderRadius:4}}>
              <span style={{fontSize:14}}>📩</span>
              <span style={{fontSize:11,fontWeight:700,color:showFormRecebidos?"#2E7D32":GOLD_DARK,flex:1}}>Formulários recebidos via WhatsApp</span>
              {novosFormularios>0 && <span style={{fontSize:10,fontWeight:700,padding:"2px 9px",borderRadius:12,background:"#2E7D32",color:"#fff",whiteSpace:"nowrap"}}>{novosFormularios} {novosFormularios===1?"novo":"novos"}</span>}
              <span style={{fontSize:12,color:"#9A8060"}}>{showFormRecebidos?"▲":"▼"}</span>
            </div>
            {showFormRecebidos&&(
              <div style={{marginTop:8,padding:"10px 12px",border:"1px solid "+BORDER,borderRadius:4,background:"#fff"}}>
                <FormulariosRecebidos onImportar={onImportarFormulario}/>
              </div>
            )}
          </div>
        )}
        <div style={{marginBottom:12}}>
          <Field label="Nome completo"><input style={inp} spellCheck={false} value={nome} onChange={e=>set("nome",e.target.value)} onBlur={()=>set("nome",formatarNomeProprio(nome))} placeholder="Nome completo"/></Field>
        </div>
        <div style={{display:"grid", gridTemplateColumns:"1fr 1fr", gap:12, marginBottom:12}}>
          <Field label="CPF"><input style={inp} value={cpf} onChange={e=>set("cpf",formatCpf(e.target.value))} placeholder="000.000.000-00"/></Field>
          <Field label="Telefone / WhatsApp"><input style={inp} value={maskTelefone(telefone)} onChange={e=>set("telefone",e.target.value.replace(/\D/g,""))} placeholder="(048) 99999-9999"/></Field>
        </div>
        <div style={{marginBottom:12}}>
          <Field label="E-mail"><input style={inp} type="email" spellCheck={false} value={email||""} onChange={e=>set("email",e.target.value)} placeholder="paciente@email.com"/></Field>
        </div>
        <div style={{marginBottom:12}}>
          <Field label="Data de nascimento"><input style={inp} type="date" value={dataNasc} onChange={e=>set("dataNasc",e.target.value)}/></Field>
        </div>
        {dataNasc && idade && (
          <div style={{fontSize:11, color:isMinor?PURPLE:GOLD_DARK, fontWeight:600, marginBottom:12, padding:"6px 10px", background:isMinor?"rgba(91,45,142,0.06)":GOLD_PALE, borderRadius:2, border:"1px solid "+(isMinor?"rgba(91,45,142,0.2)":GOLD_LIGHT)}}>
            {isMinor?"⚠️ Menor de idade — ":""}{idade}{isMinor?" — preencha o responsável":""}
          </div>
        )}
        {isMinor && (
          <div style={{background:"rgba(91,45,142,0.05)", border:"1px solid rgba(91,45,142,0.2)", borderRadius:3, padding:"14px 16px", marginBottom:12}}>
            <div style={{fontSize:9, letterSpacing:2, textTransform:"uppercase", color:PURPLE, fontWeight:700, marginBottom:12}}>Responsável Legal</div>
            <div style={{marginBottom:10}}>
              <Field label="Nome do responsável"><input style={inp} value={respNome} onChange={e=>set("respNome",e.target.value)} onBlur={()=>set("respNome",formatarNomeProprio(respNome))} spellCheck={false} placeholder="Nome completo"/></Field>
            </div>
            <Field label="CPF do responsável"><input style={inp} value={respCpf} onChange={e=>set("respCpf",formatCpf(e.target.value))} placeholder="000.000.000-00"/></Field>
          </div>
        )}
        {/* Assinatura digital do paciente */}
        {data.assinatura&&(
          <div style={{marginTop:12,marginBottom:8,padding:"10px 14px",background:GOLD_PALE,border:"1px solid "+GOLD,borderRadius:4}}>
            <div style={{fontSize:9,letterSpacing:2,textTransform:"uppercase",color:GOLD_DARK,fontWeight:700,marginBottom:8}}>Assinatura Digital</div>
            <img src={data.assinatura} alt="Assinatura" style={{maxWidth:280,height:"auto",border:"1px solid "+BORDER,borderRadius:3,background:"#fff"}}/>
            <div style={{fontSize:9,color:"#9A8060",marginTop:4}}>Assinatura coletada via formulário digital</div>
          </div>
        )}
        {/* Anamnese recebida via formulário — compacta e retrátil para não pesar na tela */}
        {data.anamnese && (
          <div style={{marginBottom:14}}>
            <div onClick={()=>setShowAnamnese(!showAnamnese)} style={{display:"flex",alignItems:"center",gap:10,cursor:"pointer",padding:"8px 12px",background:showAnamnese?GOLD_PALE:"#fff",border:"1px solid "+(showAnamnese?GOLD:BORDER),borderRadius:4}}>
              <span style={{fontSize:14}}>📋</span>
              <span style={{fontSize:11,fontWeight:700,color:GOLD_DARK,flex:1}}>Anamnese do paciente</span>
              <span style={{fontSize:12,color:"#9A8060"}}>{showAnamnese?"▲":"▼"}</span>
            </div>
            {showAnamnese&&(
              <div style={{marginTop:8,padding:"10px 12px",border:"1px solid "+BORDER,borderRadius:4,background:"#fff"}}>
                <AnamneseCompacta anamnese={data.anamnese}/>
              </div>
            )}
          </div>
        )}
        <div style={{borderTop:"1px solid "+BORDER, marginTop:4, paddingTop:16}}>
          <div style={{fontSize:9, letterSpacing:2, textTransform:"uppercase", color:GOLD_DARK, fontWeight:700, marginBottom:12}}>Dados da Consulta</div>
          <div style={{display:"grid", gridTemplateColumns:"1fr 1fr", gap:12, marginBottom:8}}>
            <Field label="Data"><input style={inp} type="date" value={dataConsulta} onChange={e=>set("dataConsulta",e.target.value)}/></Field>
            <Field label="Responsável clínico">
              <select style={sel} value={responsavel} onChange={e=>set("responsavel",e.target.value)}>
                {equipe.map(p=><option key={p.nome} value={p.nome}>{p.nome} — {p.area}</option>)}
              </select>
            </Field>
          </div>
          <div onClick={()=>setGerenciandoEquipe(!gerenciandoEquipe)} style={{fontSize:10,color:gerenciandoEquipe?GOLD_DARK:"#9A8060",cursor:"pointer",display:"inline-flex",alignItems:"center",gap:4,padding:"3px 8px",border:"1px solid "+(gerenciandoEquipe?GOLD:BORDER),borderRadius:20,marginBottom:gerenciandoEquipe?12:0}}>
            {gerenciandoEquipe?"✓ Concluir":"✎ Gerenciar equipe clínica"}
          </div>
          {gerenciandoEquipe&&(
            <div style={{padding:"12px 14px",background:CREAM,border:"1px solid "+BORDER,borderRadius:3,marginTop:8}}>
              <div style={{display:"flex",flexDirection:"column",gap:8,marginBottom:10}}>
                {equipe.map((p,i)=>(
                  <div key={i} style={{display:"flex",gap:6,alignItems:"center"}}>
                    <input spellCheck={false} style={{flex:1,padding:"6px 8px",border:"1px solid "+GOLD,borderRadius:2,fontSize:12,fontWeight:600,color:GOLD_DARK,background:GOLD_PALE,outline:"none",fontFamily:"inherit"}} value={p.nome} onChange={e=>editarMembro(i,"nome",e.target.value)} placeholder="Nome"/>
                    <input style={{flex:1,padding:"6px 8px",border:"1px solid "+BORDER,borderRadius:2,fontSize:11,color:"#5C4A2A",background:"#fff",outline:"none",fontFamily:"inherit"}} value={p.area} onChange={e=>editarMembro(i,"area",e.target.value)} spellCheck={false} placeholder="Especialidade"/>
                    <div onClick={()=>removerMembro(i)} style={{fontSize:10,color:"#9A8060",cursor:"pointer",padding:"4px 8px",border:"1px solid "+BORDER,borderRadius:2,flexShrink:0}}>✕</div>
                  </div>
                ))}
              </div>
              {!adicionandoMembro?(
                <div onClick={()=>setAdicionandoMembro(true)} style={{display:"flex",alignItems:"center",justifyContent:"center",gap:6,padding:"8px",border:"1.5px dashed "+BORDER,borderRadius:2,cursor:"pointer",color:GOLD_DARK,fontSize:11,fontWeight:600}}>+ Novo membro</div>
              ):(
                <div style={{display:"flex",gap:6,alignItems:"center"}}>
                  <input style={{flex:1,padding:"7px 8px",border:"1px solid "+GOLD,borderRadius:2,fontSize:12,outline:"none",fontFamily:"inherit"}} value={novoMembro.nome} onChange={e=>setNovoMembro(p=>({...p,nome:e.target.value}))} spellCheck={false} placeholder="Nome completo" autoFocus/>
                  <input style={{flex:1,padding:"7px 8px",border:"1px solid "+BORDER,borderRadius:2,fontSize:11,outline:"none",fontFamily:"inherit"}} value={novoMembro.area} onChange={e=>setNovoMembro(p=>({...p,area:e.target.value}))} spellCheck={false} placeholder="Especialidade"/>
                  <div onClick={adicionarMembro} style={{padding:"7px 12px",background:GOLD,color:"#fff",borderRadius:2,fontSize:11,fontWeight:700,cursor:"pointer",flexShrink:0}}>+ Add</div>
                  <div onClick={()=>{setAdicionandoMembro(false);setNovoMembro({nome:"",area:""}); }} style={{padding:"7px 8px",border:"1px solid "+BORDER,borderRadius:2,fontSize:11,cursor:"pointer",color:"#9A8060",flexShrink:0}}>✕</div>
                </div>
              )}
              <div style={{fontSize:9,color:"#9A8060",marginTop:8}}>✦ Alterações salvas automaticamente.</div>
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}

// ─── PARTE 2: ODONTOGRAMA ─────────────────────────
const QUADRANTES = {
  q1:[18,17,16,15,14,13,12,11], q2:[21,22,23,24,25,26,27,28],
  q3:[38,37,36,35,34,33,32,31], q4:[41,42,43,44,45,46,47,48],
};
const DECIDUOS = {
  d1:[55,54,53,52,51], d2:[61,62,63,64,65],
  d3:[85,84,83,82,81], d4:[71,72,73,74,75],
};
const SEGMENTOS = {
  "Anterior":      {sup:[13,12,11,21,22,23], inf:[33,32,31,41,42,43]},
  "Post. Direita": {sup:[18,17,16,15,14],    inf:[48,47,46,45,44]},
  "Post. Esquerda":{sup:[28,27,26,25,24],    inf:[38,37,36,35,34]},
};
const BOCA_TODA = Object.values(QUADRANTES).flat();
const ARCADA_DENTES = {
  Superior:[...QUADRANTES.q1,...QUADRANTES.q2],
  Inferior:[...QUADRANTES.q3,...QUADRANTES.q4],
};
// ACHADOS now in p2.achados state

function tipoDente(n) {
  const u=n%10;
  if(u===8) return "siso";
  if(u>=6) return "molar";
  if(u>=4) return "premolar";
  return "anterior";
}

function Dente({numero, achadoAtivo, achadosDente, onClick, achados}) {
  const tipo=tipoDente(numero), size=tipo==="molar"?28:tipo==="premolar"?24:22;
  const achadosDenteArr=Object.entries(achadosDente[numero]||{}).filter(([,v])=>v);
  const tem=achadosDenteArr.length>0;
  const cor=tem?achados.find(a=>a.id===achadosDenteArr[0][0])?.cor:null;
  const marcado=achadoAtivo&&achadosDente[numero]?.[achadoAtivo];
  return (
    <div onClick={()=>onClick(numero)} style={{display:"flex",flexDirection:"column",alignItems:"center",gap:3,cursor:"pointer"}}>
      <div style={{width:size,height:size,borderRadius:tipo==="anterior"?"50%":4,border:"2px solid "+(marcado?GOLD_DARK:tem?cor:BORDER),background:tem?cor+"33":achadoAtivo?GOLD_PALE:"#fff",position:"relative",transition:"all 0.12s",boxShadow:marcado?"0 0 0 2px "+GOLD_PALE:"none",display:"flex",alignItems:"center",justifyContent:"center"}}>
        {marcado&&<span style={{fontSize:9,color:GOLD_DARK,fontWeight:900}}>✓</span>}
        {!achadoAtivo&&achadosDenteArr.length>1&&<div style={{position:"absolute",top:-4,right:-4,width:10,height:10,borderRadius:"50%",background:achados.find(a=>a.id===achadosDenteArr[1][0])?.cor,border:"1px solid #fff"}}/>}
      </div>
      <span style={{fontSize:8,color:marcado?GOLD_DARK:tem?cor:"#B0A090",fontWeight:tem||marcado?700:400}}>{numero}</span>
    </div>
  );
}

function P2({data, setData}) {
  const {achadosDente={}, achadoAtivo=null, segAtivo=null, arcadaAtiva=null, obsTexto="", obsCorrigido="", notasInternas="", faltouConsulta=false} = data;
  const ACHADOS = data.achados || ACHADOS_DEFAULT;
  const [editandoAchados, setEditandoAchados] = useState(false);
  const [novoAchado, setNovoAchado] = useState({label:"", cor:"#4CAF50"});
  const [adicionando, setAdicionando] = useState(false);
  const set = (k,v) => setData(p=>({...p,[k]:v}));

  const toggleDente = n => {
    if(!achadoAtivo) return;
    setData(p=>({...p,achadosDente:{...p.achadosDente,[n]:{...(p.achadosDente[n]||{}),[achadoAtivo]:!p.achadosDente[n]?.[achadoAtivo]}}}));
  };

  const aplicarSelecao = (seg, arc) => {
    if(!achadoAtivo) return;
    let dentes=[];
    if(seg&&arc){const s=SEGMENTOS[seg];dentes=arc==="Superior"?s.sup:arc==="Inferior"?s.inf:[...s.sup,...s.inf];}
    else if(seg){const s=SEGMENTOS[seg];dentes=[...s.sup,...s.inf];}
    else if(arc){dentes=arc==="Ambas"?BOCA_TODA:ARCADA_DENTES[arc]||[];}
    if(!dentes.length) return;
    const all=dentes.every(d=>achadosDente[d]?.[achadoAtivo]);
    setData(p=>{const novo={...p.achadosDente};dentes.forEach(d=>{novo[d]={...(novo[d]||{}),[achadoAtivo]:!all};});return{...p,achadosDente:novo,segAtivo:null,arcadaAtiva:null};});
  };

  const limpar = () => setData(p=>({...p,achadosDente:{},achadoAtivo:null}));

  const resumo = ACHADOS.map(a=>{const dentes=Object.entries(achadosDente).filter(([k,v])=>k!=="_geral"&&v&&v[a.id]).map(([d])=>parseInt(d)).sort((x,y)=>x-y);const geral=achadosDente["_geral"]?.[a.id]||false;return{...a,dentes,geral};}).filter(a=>a.dentes.length>0||a.geral);
  const aObj = ACHADOS.find(a=>a.id===achadoAtivo);

  return (
    <div style={{maxWidth:680, margin:"0 auto", padding:"20px 16px 40px"}}>
      <Card>
        <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:16,paddingBottom:12,borderBottom:"1px solid "+BORDER}}>
          <div style={{display:"flex",alignItems:"center",gap:10}}>
            <span style={{fontSize:18}}>🦷</span>
            <span style={{fontSize:11,letterSpacing:2,textTransform:"uppercase",color:GOLD_DARK,fontWeight:700}}>Odontograma</span>
          </div>
          {resumo.length>0&&<div onClick={limpar} style={{fontSize:10,color:"#E57373",cursor:"pointer",padding:"3px 10px",border:"1px solid #E57373",borderRadius:20}}>✕ Limpar tudo</div>}
        </div>

        {/* Achados */}
        <div style={{marginBottom:14}}>
          <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:8}}>
            <div style={{fontSize:9,letterSpacing:2,textTransform:"uppercase",color:"#9A8060"}}>Achados clínicos</div>
            <div style={{display:"flex",gap:6}}>
              <div onClick={()=>setAdicionando(!adicionando)} style={{fontSize:10,color:GOLD_DARK,cursor:"pointer",padding:"2px 8px",border:"1px solid "+GOLD,borderRadius:20}}>+ Novo</div>
              <div onClick={()=>setEditandoAchados(!editandoAchados)} style={{fontSize:10,color:editandoAchados?"#E57373":"#9A8060",cursor:"pointer",padding:"2px 8px",border:"1px solid "+(editandoAchados?"#E57373":BORDER),borderRadius:20}}>{editandoAchados?"✓ Concluir":"✎ Editar"}</div>
            </div>
          </div>
          {adicionando&&(
            <div style={{padding:"10px",background:GOLD_PALE,border:"1px solid "+GOLD,borderRadius:3,marginBottom:10}}>
              <div style={{display:"flex",gap:8,alignItems:"center",flexWrap:"wrap"}}>
                <input style={{flex:1,padding:"6px 10px",border:"1px solid "+BORDER,borderRadius:2,fontSize:12,outline:"none",fontFamily:"inherit",minWidth:120}} placeholder="Nome do achado" value={novoAchado.label} onChange={e=>setNovoAchado(p=>({...p,label:e.target.value}))}/>
                <input type="color" value={novoAchado.cor} onChange={e=>setNovoAchado(p=>({...p,cor:e.target.value}))} style={{width:30,height:28,border:"1px solid "+BORDER,borderRadius:2,cursor:"pointer",padding:2}}/>
                <div onClick={()=>{if(!novoAchado.label.trim())return;const id="c_"+Date.now();set("achados",[...ACHADOS,{id,label:novoAchado.label.trim(),cor:novoAchado.cor}]);setNovoAchado({label:"",cor:"#4CAF50"});setAdicionando(false);}} style={{padding:"6px 12px",background:GOLD,color:"#fff",borderRadius:2,fontSize:11,fontWeight:700,cursor:"pointer"}}>+ Adicionar</div>
                <div onClick={()=>setAdicionando(false)} style={{padding:"6px 10px",border:"1px solid "+BORDER,color:"#9A8060",borderRadius:2,fontSize:11,cursor:"pointer"}}>✕</div>
              </div>
            </div>
          )}
          <div style={{display:"flex",gap:6,flexWrap:"wrap"}}>
            {ACHADOS.map(a=>{
              const ativo=achadoAtivo===a.id,qtd=Object.entries(achadosDente).filter(([k,v])=>k!=="_geral"&&v&&v[a.id]).length,isGeral=achadosDente["_geral"]?.[a.id]||false;
              return(<div key={a.id} style={{position:"relative",display:"flex",alignItems:"center"}}>
                {editandoAchados&&<div onClick={()=>{set("achados",ACHADOS.filter(x=>x.id!==a.id));}} style={{position:"absolute",top:-4,right:-4,width:14,height:14,borderRadius:"50%",background:"#E57373",color:"#fff",fontSize:9,display:"flex",alignItems:"center",justifyContent:"center",cursor:"pointer",zIndex:10,lineHeight:1}}>✕</div>}
                <div onClick={()=>set("achadoAtivo",ativo?null:a.id)} style={{padding:"5px 12px",borderRadius:20,fontSize:11,cursor:"pointer",border:"2px solid "+(ativo?a.cor:(qtd>0||isGeral)?a.cor+"88":BORDER),background:ativo?a.cor:(qtd>0||isGeral)?a.cor+"11":"#fff",color:ativo?"#fff":(qtd>0||isGeral)?a.cor:"#5C4A2A",fontWeight:ativo||qtd>0||isGeral?700:400,display:"flex",alignItems:"center",gap:5}}>
                <div style={{width:8,height:8,borderRadius:"50%",background:ativo?"#fff":a.cor}}/>
                {a.label}
                {qtd>0&&<span style={{fontSize:9,background:ativo?"rgba(255,255,255,0.3)":a.cor,color:"#fff",borderRadius:10,padding:"1px 5px"}}>{qtd}</span>}
                {isGeral&&qtd===0&&<span style={{fontSize:9,background:ativo?"rgba(255,255,255,0.3)":a.cor,color:"#fff",borderRadius:10,padding:"1px 5px"}}>✓</span>}
              </div>
              </div>);
            })}
          </div>
          {achadoAtivo&&<div style={{marginTop:10}}>
            {/* Header do achado — SEM background colorido para não interferir no spellCheck */}
            <div style={{padding:"8px 12px",border:"1px solid #ddd",borderRadius:"3px 3px 0 0",fontSize:11,color:"#5C4A2A",fontWeight:600,display:"flex",justifyContent:"space-between",alignItems:"center",background:"#fafafa"}}>
              <span style={{display:"flex",alignItems:"center",gap:6}}>
                <span style={{width:8,height:8,borderRadius:"50%",background:aObj.cor,display:"inline-block"}}/>
                Marcando: {aObj.label}
              </span>
              <span style={{display:"flex",alignItems:"center",gap:8}}>
                <span onClick={()=>{setData(p=>({...p,achadosDente:{...p.achadosDente,_geral:{...(p.achadosDente._geral||{}),[achadoAtivo]:!p.achadosDente._geral?.[achadoAtivo]}}}));}} style={{cursor:"pointer",color:achadosDente["_geral"]?.[achadoAtivo]?"#2E7D32":GOLD_DARK,fontSize:10,padding:"2px 8px",border:"1px solid "+(achadosDente["_geral"]?.[achadoAtivo]?"#4CAF50":GOLD),borderRadius:20,background:achadosDente["_geral"]?.[achadoAtivo]?"#E8F5E9":"#fff"}}>{achadosDente["_geral"]?.[achadoAtivo]?"✓ Região registrada":"+ Nova região"}</span>
                <span onClick={()=>set("achadoAtivo",null)} style={{cursor:"pointer",color:"#9A8060",fontSize:12}}>✕</span>
              </span>
            </div>
            {/* Textarea FORA de qualquer container colorido */}
            <textarea
              spellCheck="true"
              lang="pt-BR"
              autoCorrect="on"
              autoCapitalize="sentences"
              value={(data.obsAchados||{})[achadoAtivo]||""}
              onChange={e=>set("obsAchados",{...(data.obsAchados||{}),[achadoAtivo]:e.target.value})}
              placeholder={"Observação: "+aObj.label.toLowerCase()+"..."}
              style={{
                display:"block",
                width:"100%",
                padding:"10px 12px",
                border:"1px solid #ddd",
                borderTop:"none",
                borderRadius:"0 0 3px 3px",
                fontSize:13,
                fontFamily:"Arial,sans-serif",
                resize:"vertical",
                minHeight:60,
                background:"#fff",
                color:"#222",
                boxSizing:"border-box",
                outline:"none",
              }}
            />
          </div>}
        </div>

        {/* Seletor região */}
        <div style={{marginBottom:14,opacity:achadoAtivo?1:0.4,pointerEvents:achadoAtivo?"auto":"none"}}>
          <div style={{fontSize:9,letterSpacing:2,textTransform:"uppercase",color:"#9A8060",marginBottom:8}}>Selecionar por região e arcada</div>
          <div style={{display:"flex",gap:12,flexWrap:"wrap",alignItems:"flex-start"}}>
            <div>
              <div style={{fontSize:8.5,letterSpacing:1.5,textTransform:"uppercase",color:"#9A8060",marginBottom:5}}>Região</div>
              <div style={{display:"flex",flexDirection:"column",gap:4}}>
                {Object.keys(SEGMENTOS).map(seg=>(
                  <div key={seg} onClick={()=>set("segAtivo",segAtivo===seg?null:seg)} style={{padding:"5px 12px",borderRadius:20,fontSize:11,cursor:"pointer",border:"1.5px solid "+(segAtivo===seg?GOLD_DARK:BORDER),background:segAtivo===seg?GOLD_PALE:"#fff",color:segAtivo===seg?GOLD_DARK:"#5C4A2A",fontWeight:segAtivo===seg?700:400}}>{seg}</div>
                ))}
              </div>
            </div>
            <div style={{alignSelf:"stretch",width:1,background:BORDER,margin:"16px 0"}}/>
            <div>
              <div style={{fontSize:8.5,letterSpacing:1.5,textTransform:"uppercase",color:"#9A8060",marginBottom:5}}>Arcada</div>
              <div style={{display:"flex",flexDirection:"column",gap:4}}>
                {["Superior","Inferior","Ambas"].map(arc=>(
                  <div key={arc} onClick={()=>set("arcadaAtiva",arcadaAtiva===arc?null:arc)} style={{padding:"5px 12px",borderRadius:20,fontSize:11,cursor:"pointer",border:"1.5px solid "+(arcadaAtiva===arc?GOLD_DARK:BORDER),background:arcadaAtiva===arc?GOLD_PALE:"#fff",color:arcadaAtiva===arc?GOLD_DARK:"#5C4A2A",fontWeight:arcadaAtiva===arc?700:400}}>{arc}</div>
                ))}
              </div>
            </div>
            {(segAtivo||arcadaAtiva)&&(
              <div style={{display:"flex",flexDirection:"column",gap:6,justifyContent:"center"}}>
                <div onClick={()=>aplicarSelecao(segAtivo,arcadaAtiva)} style={{padding:"10px 14px",borderRadius:3,background:GOLD,color:"#fff",fontSize:11,fontWeight:700,cursor:"pointer",textAlign:"center",lineHeight:1.6}}>
                  ✓ Aplicar<br/><span style={{fontSize:9,fontWeight:400,opacity:0.85}}>{[segAtivo,arcadaAtiva].filter(Boolean).join(" · ")}</span>
                </div>
              </div>
            )}
            <div style={{display:"flex",flexDirection:"column",justifyContent:"center"}}>
              <div style={{fontSize:8.5,letterSpacing:1.5,textTransform:"uppercase",color:"#9A8060",marginBottom:5}}>Atalho</div>
              <div onClick={()=>aplicarSelecao(null,"Ambas")} style={{padding:"5px 12px",borderRadius:20,fontSize:11,cursor:"pointer",border:"1.5px solid "+BORDER,background:"#fff",color:"#5C4A2A"}}>Boca Toda</div>
            </div>
          </div>
        </div>

        {/* Odontograma visual */}
        <div style={{background:CREAM,borderRadius:3,padding:"14px 6px",border:"1px solid "+BORDER}}>
          <div style={{textAlign:"center",fontSize:9,letterSpacing:1.5,color:"#C0B090",textTransform:"uppercase",marginBottom:6}}>Superior</div>
          <div style={{display:"flex",justifyContent:"center",gap:3,marginBottom:8}}>
            <div style={{display:"flex",gap:3,paddingRight:8,borderRight:"1px dashed "+BORDER}}>
              {QUADRANTES.q1.map(n=><Dente key={n} numero={n} achadoAtivo={achadoAtivo} achadosDente={achadosDente} onClick={toggleDente} achados={ACHADOS}/>)}
            </div>
            <div style={{display:"flex",gap:3,paddingLeft:8}}>
              {QUADRANTES.q2.map(n=><Dente key={n} numero={n} achadoAtivo={achadoAtivo} achadosDente={achadosDente} onClick={toggleDente} achados={ACHADOS}/>)}
            </div>
          </div>
          <div style={{borderTop:"1px dashed "+BORDER,margin:"4px 0"}}/>
          <div style={{display:"flex",justifyContent:"center",gap:3,marginTop:8}}>
            <div style={{display:"flex",gap:3,paddingRight:8,borderRight:"1px dashed "+BORDER}}>
              {[...QUADRANTES.q4].reverse().map(n=><Dente key={n} numero={n} achadoAtivo={achadoAtivo} achadosDente={achadosDente} onClick={toggleDente} achados={ACHADOS}/>)}
            </div>
            <div style={{display:"flex",gap:3,paddingLeft:8}}>
              {[...QUADRANTES.q3].reverse().map(n=><Dente key={n} numero={n} achadoAtivo={achadoAtivo} achadosDente={achadosDente} onClick={toggleDente} achados={ACHADOS}/>)}
            </div>
          </div>
          <div style={{textAlign:"center",fontSize:9,letterSpacing:1.5,color:"#C0B090",textTransform:"uppercase",marginTop:6}}>Inferior</div>
          <div style={{display:"flex",justifyContent:"space-between",marginTop:6,padding:"0 8px"}}>
            <span style={{fontSize:9,color:"#C0B090"}}>← DIREITO</span>
            <span style={{fontSize:9,color:"#C0B090"}}>ESQUERDO →</span>
          </div>

          {/* Dentes decíduos */}
          <div style={{borderTop:"1px dashed "+BORDER,marginTop:8,paddingTop:8}}>
            <div style={{textAlign:"center",fontSize:8,letterSpacing:1.5,color:"#C0B090",textTransform:"uppercase",marginBottom:5,opacity:0.7}}>Decíduos</div>
            <div style={{display:"flex",justifyContent:"center",gap:2,marginBottom:4}}>
              <div style={{display:"flex",gap:2,paddingRight:5,borderRight:"1px dashed "+BORDER}}>
                {DECIDUOS.d1.map(n=><Dente key={n} numero={n} achadoAtivo={achadoAtivo} achadosDente={achadosDente} onClick={toggleDente} achados={ACHADOS}/>)}
              </div>
              <div style={{display:"flex",gap:2,paddingLeft:5}}>
                {DECIDUOS.d2.map(n=><Dente key={n} numero={n} achadoAtivo={achadoAtivo} achadosDente={achadosDente} onClick={toggleDente} achados={ACHADOS}/>)}
              </div>
            </div>
            <div style={{borderTop:"1px dashed "+BORDER,margin:"3px 0"}}/>
            <div style={{display:"flex",justifyContent:"center",gap:2,marginTop:4}}>
              <div style={{display:"flex",gap:2,paddingRight:5,borderRight:"1px dashed "+BORDER}}>
                {[...DECIDUOS.d3].reverse().map(n=><Dente key={n} numero={n} achadoAtivo={achadoAtivo} achadosDente={achadosDente} onClick={toggleDente} achados={ACHADOS}/>)}
              </div>
              <div style={{display:"flex",gap:2,paddingLeft:5}}>
                {[...DECIDUOS.d4].reverse().map(n=><Dente key={n} numero={n} achadoAtivo={achadoAtivo} achadosDente={achadosDente} onClick={toggleDente} achados={ACHADOS}/>)}
              </div>
            </div>
          </div>
        </div>

        {/* Resumo achados */}
        {resumo.length>0&&(
          <div style={{marginTop:14}}>
            <div style={{fontSize:9,letterSpacing:2,textTransform:"uppercase",color:"#9A8060",marginBottom:8}}>Resumo dos achados</div>
            <div style={{display:"flex",flexDirection:"column",gap:6}}>
              {resumo.map(a=>(
                <div key={a.id} style={{display:"flex",alignItems:"center",gap:0,border:"1px solid "+BORDER,borderRadius:3,overflow:"hidden"}}>
                  <div style={{width:4,background:a.cor,alignSelf:"stretch",flexShrink:0}}/>
                  <div style={{flex:1,padding:"10px 14px",display:"flex",justifyContent:"space-between",alignItems:"center"}}>
                    <div style={{display:"flex",alignItems:"center",gap:8}}>
                      <div style={{width:8,height:8,borderRadius:"50%",background:a.cor}}/>
                      <span style={{fontSize:12,fontWeight:700,color:"#1C1410"}}>{a.label}</span>
                    </div>
                    <div style={{fontSize:10,color:"#9A8060",textAlign:"right",whiteSpace:"pre-line",maxWidth:"55%"}}>{descreverRegiao(a.dentes,true)}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </Card>

      {/* Informações Clínicas */}
      <Card>
        <SectionTitle>Informações Clínicas</SectionTitle>
        <textarea spellCheck="true" lang="pt-BR" autoCorrect="on" autoCapitalize="sentences" value={obsTexto} onChange={e=>set("obsTexto",e.target.value)} placeholder="Queixa principal do paciente, histórico clínico, sinais e sintomas..." style={{width:"100%",padding:"10px 12px",border:"1px solid "+BORDER,borderRadius:2,fontSize:13,color:"#1C1410",background:"#fff",fontFamily:"inherit",minHeight:90,resize:"vertical",lineHeight:1.6}}/>
        <div style={{fontSize:10,color:"#9A8060",marginTop:6}}>Este campo aparece no relatório do paciente.</div>
      </Card>

      {/* Notas internas — NUNCA aparecem no relatório, uso exclusivo da equipe */}
      <Card>
        <div style={{display:"flex",alignItems:"center",gap:6,marginBottom:10}}>
          <span style={{fontSize:13}}>🔒</span>
          <span style={{fontSize:9,letterSpacing:2,textTransform:"uppercase",color:"#7A6020",fontWeight:700}}>Notas internas</span>
        </div>
        <textarea spellCheck="true" lang="pt-BR" autoCorrect="on" autoCapitalize="sentences" value={notasInternas} onChange={e=>set("notasInternas",e.target.value)} placeholder="Anotações da equipe: ex. orçamento ainda não apresentado, pendências internas, observações que não devem ir para o paciente..." style={{width:"100%",padding:"10px 12px",border:"1px solid "+GOLD,borderRadius:2,fontSize:13,color:"#1C1410",background:GOLD_PALE,fontFamily:"inherit",minHeight:70,resize:"vertical",lineHeight:1.6}}/>
        <div style={{fontSize:10,color:GOLD_DARK,marginTop:6,fontWeight:600}}>🔒 Este campo NÃO aparece no relatório — fica só no sistema.</div>
      </Card>
    </div>
  );
}

// ─── PARTE 3: CALCULADORA ─────────────────────────
const DESCONTOS = [{label:"Sem desconto",value:0},{label:"5% à vista",value:5},{label:"10% à vista",value:10},{label:"Outro",value:-1}];
const FORMAS = [
  {id:"dinheiro",label:"Dinheiro",icon:"💵",taxa:0},
  {id:"pix",label:"PIX",icon:"⚡",taxa:0},
  {id:"boleto",label:"Boleto",icon:"📄",taxa:0},
  {id:"debito",label:"Cartão de débito",icon:"💳",taxa:1.99},
  {id:"credito",label:"Cartão de crédito",icon:"💳",taxa:4.99},
];

// ─── PLANOS PAGSEGURO + CALCULADORA ─────────────
const PLANOS_PAGSEGURO = {
  hora: {
    label:"Na hora", descricao:"Recebimento imediato",
    taxaInt:5.59, jurosMes:3.49, badge:"Antecipado",
  },
  dias14: {
    label:"14 dias", descricao:"Plano atual da clínica",
    taxaInt:4.59, jurosMes:2.99, badge:"Plano atual",
  },
};

// quemPaga: "comprador" = cliente paga os juros (clínica recebe líquido fixo)
//           "vendedor"  = clínica absorve os juros (cliente paga valor fixo)
function calcCreditoPlano(valorCobrado, n, plano="hora", quemPaga="comprador") {
  const p = PLANOS_PAGSEGURO[plano] || PLANOS_PAGSEGURO.hora;
  const taxaInt = valorCobrado * p.taxaInt / 100;
  const liq = valorCobrado - taxaInt;
  if(n===1) return {parcela:valorCobrado,total:valorCobrado,totalCliente:valorCobrado,liquido:liq,taxa:taxaInt,juros:0};
  const i = p.jurosMes / 100;
  if(quemPaga==="comprador") {
    // cliente paga valorCobrado + juros
    const pmt = valorCobrado * i / (1 - Math.pow(1+i,-n));
    const total = pmt * n;
    return {parcela:pmt, total, totalCliente:total, liquido:liq, taxa:taxaInt, juros:total-valorCobrado};
  } else {
    // clínica absorve juros: cliente paga valorCobrado/n fixo
    const pmt = valorCobrado / n;
    // custo real: clínica recebe valorCobrado mas precisa pagar juros implícitos
    const fvn = valorCobrado * i * Math.pow(1+i,n) / (Math.pow(1+i,n)-1) * n;
    const jurosAbsorvido = fvn - valorCobrado;
    return {parcela:pmt, total:valorCobrado, totalCliente:valorCobrado, liquido:liq-jurosAbsorvido, taxa:taxaInt, juros:0, jurosAbsorvido};
  }
}

// Modo "quanto quero receber" — calcula valorCobrado a partir do líquido
function calcInverso(liqDesejado, n, plano="hora", quemPaga="comprador") {
  const p = PLANOS_PAGSEGURO[plano] || PLANOS_PAGSEGURO.hora;
  const i = p.jurosMes / 100;
  const taxaIntPct = p.taxaInt / 100;
  if(quemPaga==="comprador") {
    // líq = cobrado*(1-taxaInt) → cobrado = líq/(1-taxaInt)
    const cobrado = liqDesejado / (1 - taxaIntPct);
    return calcCreditoPlano(cobrado, n, plano, quemPaga);
  } else {
    // líq = cobrado*(1-taxaInt) - jurosAbsorvido
    // Aproximação: cobrado ≈ (liq + jurosAbsorvido)/(1-taxaInt)
    // Iteramos 3x
    let cobrado = liqDesejado / (1 - taxaIntPct);
    for(let k=0; k<5; k++) {
      const r = calcCreditoPlano(cobrado, n, plano, quemPaga);
      const diff = r.liquido - liqDesejado;
      cobrado -= diff * 0.9;
    }
    return calcCreditoPlano(cobrado, n, plano, quemPaga);
  }
}

// Legacy — mantido para compatibilidade
function calcCreditoHora(valor,n) { return calcCreditoPlano(valor,n,"hora","comprador"); }
function calcCredito14dias(valor,n) { return calcCreditoPlano(valor,n,"dias14","comprador"); }
function calcCredito(valor,n) { return calcCreditoPlano(valor,n,"hora","comprador"); }


function VerificadorTaxas({plano}) {
  const [status, setStatus] = useState(null);
  const [msg, setMsg] = useState("");

  const verificar = async () => {
    setStatus("checking"); setMsg("");
    try {
      const res = await fetch("https://api.anthropic.com/v1/messages",{
        method:"POST",
        headers:{"Content-Type":"application/json","anthropic-dangerous-direct-browser-access":"true"},
        body:JSON.stringify({
          model:"claude-sonnet-4-20250514",max_tokens:300,
          system:"Verifique taxas PagBank crédito parcelado. Responda SOMENTE JSON: {taxaVista_hora,taxaParc_hora,taxaVista_14,taxaParc_14,juros_14,mudou,data}. Compare: hora={4.99%,5.59%,3.49%am}, 14dias={3.99%,4.59%,2.99%am}. Se mudou=true, descreva em campo 'diff'.",
          messages:[{role:"user",content:"Taxas atuais PagBank maquininha crédito parcelado 2026?"}]
        })
      });
      const d = await res.json();
      const txt = d.content.filter(b=>b.type==="text").map(b=>b.text).join("").trim();
      const j = JSON.parse(txt.replace(/```json|```/g,"").trim());
      if(j.mudou) {setStatus("alerta");setMsg("⚠️ Taxas mudaram! "+JSON.stringify(j.diff||j));}
      else {setStatus("ok");setMsg("✓ Taxas verificadas em "+j.data+". Sem alterações.");}
    } catch(e) {setStatus("erro");setMsg("Erro ao verificar. Cheque manualmente no app PagBank.");}
  };

  return (
    <div style={{marginTop:12,padding:"10px 14px",background:status==="alerta"?"rgba(229,115,115,0.06)":CREAM,border:"1px solid "+(status==="alerta"?"#E57373":status==="ok"?"#4CAF50":BORDER),borderRadius:3}}>
      <div style={{display:"flex",alignItems:"center",justifyContent:"space-between"}}>
        <div style={{fontSize:9,letterSpacing:1.5,textTransform:"uppercase",color:GOLD_DARK,fontWeight:600}}>Taxas PagBank</div>
        <div onClick={status==="checking"?null:verificar} style={{fontSize:10,color:GOLD_DARK,cursor:"pointer",padding:"3px 10px",border:"1px solid "+GOLD,borderRadius:20,opacity:status==="checking"?0.5:1}}>
          {status==="checking"?"Verificando...":"🔄 Verificar agora"}
        </div>
      </div>
      {msg&&<div style={{fontSize:10,marginTop:6,color:status==="alerta"?"#C62828":status==="ok"?"#2E7D32":"#9A8060"}}>{msg}</div>}
      <div style={{fontSize:9,color:"#9A8060",marginTop:4}}>Plano atual: {plano==="dias14"?"14 dias (3.99% / 4.59%)":"Na hora (4.99% / 5.59%)"}</div>
    </div>
  );
}

function P3({vb:valorBruto,setVb:setValorBruto,ds:descSel,setDs:setDescSel,dc:descCustom,setDc:setDescCustom,fc:formasChecked,setFc:setFormasChecked,fa:formaAtiva,setFa:setFormaAtiva,bm:boletoModo,setBm:setBoletoModo,bp:boletoParc,setBp:setBoletoParc,bj:boletoJuros,setBj:setBoletoJuros,bi:boletoIsento,setBi:setBoletoIsento,ci:creditoIsento,setCi:setCreditoIsento,cp:creditoParc,setCp:setCreditoParc,tb:tab,setTb:setTab,entrada,setEntrada,entradaTipo,setEntradaTipo,entradaVal,setEntradaVal,saldoTipo,setSaldoTipo,ct=false,setCt,bt=false,setBt,planoExterno,setPlanoExterno,p3QuemPaga,setP3QuemPaga,boletoComDesconto=false,setBoletoComDesconto,p4State=null,modoRel="soma",setModoRel,bpSel,setBpSel,cpSel,setCpSel}) {
  const [plano, setPlanoLocal] = React.useState(planoExterno||"hora");
  const setPlano = (v) => { setPlanoLocal(v); if(setPlanoExterno) setPlanoExterno(v); };
  const planoAtual = plano;
  const quemPaga = p3QuemPaga || "comprador";
  const setQuemPaga = (v) => { if(setP3QuemPaga) setP3QuemPaga(v); };
  const [modoCred, setModoCred] = React.useState("cobrar");
  const [valorCobrarInput, setValorCobrarInput] = React.useState("");

  const descPct=descSel===-1?(parseFloat(descCustom)||0):descSel;
  const valorBase=parseFloat(String(valorBruto).replace(",","."))||0;
  const descVal=valorBase*descPct/100;
  const valorFinal=valorBase-descVal;
  const nBoleto=parseInt(boletoParc)||1;
  const nIsentoCredito=parseInt(creditoIsento)||0;

  // Entrada calculations
  const entradaPct = entradaTipo === "pct" ? (parseFloat(entradaVal)||0) : 0;
  const entradaFixo = entradaTipo === "fixo" ? (parseFloat(String(entradaVal).replace(",","."))||0) : 0;
  // Desconto à vista: só aplica quando NÃO há entrada (pagamento total de uma vez)
  // Com entrada, a base de cálculo é sempre o valorBase (sem desconto)
  const baseEntrada = entrada ? valorBase : valorFinal;
  const entradaValor = entrada ? (entradaTipo === "pct" ? baseEntrada * entradaPct / 100 : entradaFixo) : 0;
  const saldo = entrada ? Math.max(0, baseEntrada - entradaValor) : valorFinal;

  const creditoBase=(entrada&&entradaValor>0&&saldoTipo==="parcelado")?saldo:valorBase;
  const baseCredInput = modoCred==="cobrar" || !valorCobrarInput
    ? creditoBase
    : parseFloat(String(valorCobrarInput).replace(",","."))||creditoBase;

  const tabelaCredito=useMemo(()=>{
    if(baseCredInput<=0) return[];
    const rows = [1,2,3,4,5,6,7,8,9,10,11,12].map(n=>{
      if(modoCred==="receber" && valorCobrarInput) {
        const r = calcInverso(baseCredInput, n, planoAtual, quemPaga);
        return {n, ...r};
      }
      return {n, ...calcCreditoPlano(baseCredInput, n, planoAtual, quemPaga)};
    });
    return rows;
  },[baseCredInput, planoAtual, quemPaga, modoCred, valorCobrarInput]);

  const creditoParcObj=creditoParc?tabelaCredito.find(r=>r.n===creditoParc):null;

  const toggleForma=id=>{
    const wasChecked = formasChecked.includes(id);
    if(!wasChecked) {
      setFormasChecked([...formasChecked, id]);
    }
    // Sempre abre o painel ao clicar — resolve valor antes de passar ao sp3
    const novoAtivo = formaAtiva === id ? null : id;
    setFormaAtiva(novoAtivo);
  };
  const desmarcarForma=id=>{
    setFormasChecked(formasChecked.filter(x=>x!==id));
    if(formaAtiva===id) setFormaAtiva(null);
  };

  const calcBoleto=()=>{
    const base=(entrada&&entradaValor>0&&saldoTipo==="parcelado")?saldo:valorFinal;
    if(boletoModo==="avista") return{total:base,parcela:base,n:1,juros:0};
    const nLim=parseInt(boletoIsento)||0;
    let total=base;
    if(boletoJuros==="com_juros") total=base*(1+0.012*nBoleto);
    else if(boletoJuros==="combinado"&&nBoleto>nLim) total=base*(1+0.012*(nBoleto-nLim));
    return{total,parcela:total/nBoleto,n:nBoleto,juros:total-base};
  };

  const Chip=({label,ativo,onClick})=>(
    <div onClick={onClick} style={{padding:"5px 14px",borderRadius:20,fontSize:11,cursor:"pointer",border:"1.5px solid "+(ativo?GOLD_DARK:BORDER),background:ativo?GOLD_PALE:"#fff",color:ativo?GOLD_DARK:"#5C4A2A",fontWeight:ativo?700:400,transition:"all 0.15s"}}>{label}</div>
  );

  // PROPOSTA RENDER
  // modoPreview agora vem via props (modoRel/setModoRel)

  const renderProposta=()=>{
    if(valorFinal<=0||formasChecked.length===0) return(
      <div style={{padding:20,background:"#fff",border:"1px solid "+BORDER,borderRadius:4,fontSize:13,color:"#9A8060",textAlign:"center"}}>
        {valorFinal<=0?"Informe o valor na calculadora.":"Selecione formas de pagamento na calculadora."}
      </div>
    );

    const temPix=formasChecked.includes("pix"),temDin=formasChecked.includes("dinheiro");
    const temBolAv=formasChecked.includes("boleto")&&boletoModo==="avista";
    const temDeb=formasChecked.includes("debito");
    const avGrupo=[temPix,temDin,temBolAv,temDeb].filter(Boolean).length>=2;
    const avIcons=[temPix&&"⚡",temDin&&"💵",temBolAv&&"📄",temDeb&&"💳"].filter(Boolean).join("");
    const avLabel=[temPix&&"PIX",temDin&&"Dinheiro",temBolAv&&"Boleto",temDeb&&"Débito"].filter(Boolean).join(" · ");

    // Verificar se há propostas individuais
    const itensSepP3 = [...(p4State?.itens||[]).filter(it=>it.ativo&&it.proposta),...(p4State?.customProcs||[]).filter(it=>it.ativo&&it.proposta)];
    const temSep = itensSepP3.length > 0;
    const totalAtivosP3 = ((p4State?.itens||[]).filter(i=>i.ativo).length) + ((p4State?.customProcs||[]).filter(i=>i.ativo).length);

    return(
      <div>
        {/* Toggle modo preview */}
        {temSep&&totalAtivosP3>1&&(
          <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:12,padding:"10px 14px",background:"#fff",border:"1px solid "+BORDER,borderRadius:4}}>
            <span style={{fontSize:11,color:"#5C4A2A",flex:1,fontWeight:600}}>Modo de apresentação:</span>
            <div style={{display:"flex",gap:6}}>
              {[["soma","Soma tudo"],["separado","Separado"],["ambos","Ambos"]].map(([k,l])=>(
                <div key={k} onClick={()=>setModoRel&&setModoRel(k)} style={{padding:"6px 12px",borderRadius:20,cursor:"pointer",border:"1.5px solid "+(modoRel===k?GOLD_DARK:BORDER),background:modoRel===k?GOLD_PALE:"#fff",fontSize:11,fontWeight:modoRel===k?700:400,color:modoRel===k?GOLD_DARK:"#5C4A2A"}}>{l}</div>
              ))}
            </div>
          </div>
        )}

        {/* Propostas individuais — modo separado */}
        {temSep&&(modoRel==="separado"||modoRel==="ambos"||totalAtivosP3<=1)&&(
          <div style={{marginBottom:12}}>
            <div style={{fontSize:9,letterSpacing:2,textTransform:"uppercase",color:GOLD_DARK,fontWeight:700,marginBottom:10}}>Propostas</div>
            {itensSepP3.map((it,idx)=>{
              const proc=(p4State?.procsBase||[]).find(p=>p.id===it.id)||{nome:it.nome||it.id};
              const prop=it.proposta;
              const vb2=parseFloat(String(prop.vb||0).replace(",","."))||0;
              const dp2=prop.ds===-1?(parseFloat(prop.dc)||0):(prop.ds||0);
              const vf2=dp2>0?vb2*(1-dp2/100):vb2;
              // Entrada individual
              const propEntrada=prop.entrada||false;
              const propEntradaTipo=prop.entradaTipo||"pct";
              const propEntradaVal=parseFloat(String(prop.entradaVal||"0").replace(",","."))||0;
              const propBaseEntrada=propEntrada?vb2:vf2;
              const propEntradaValor=propEntrada?(propEntradaTipo==="pct"?propBaseEntrada*propEntradaVal/100:propEntradaVal):0;
              const propSaldo=propEntrada?Math.max(0,propBaseEntrada-propEntradaValor):vf2;
              const propPlano=prop.plano||"hora";
              const propQuem=prop.quemPaga||"comprador";
              const propCi=parseInt(prop.ci||"0");
              const propCp=prop.cp?parseInt(prop.cp):null;
              const creditoBaseInd=(propEntrada&&propEntradaValor>0&&(prop.saldoTipo||"parcelado")==="parcelado")?propSaldo:vb2;
              const tCp=(prop.fc&&prop.fc.includes("credito"))
                ?[1,2,3,4,5,6,7,8,9,10,11,12].map(n=>{const r=calcCreditoPlano(creditoBaseInd,n,propPlano,propQuem);return{n,...r};})
                :[];
              const tCpf=propCp?tCp.filter(r=>r.n===1||r.n<=propCp):tCp;
              const propBp=parseInt(prop.bp||"6");
              const propBj=prop.bj||"sem_juros";
              const propBi=parseInt(prop.bi||"3");
              const bBase2=(propEntrada&&propEntradaValor>0&&(prop.saldoTipo||"parcelado")==="parcelado")?propSaldo:(prop.boletoComDesconto?vf2:vb2);
              const bLs=(prop.fc&&prop.fc.includes("boleto")&&(prop.bm||"avista")==="parcelado")
                ?Array.from({length:propBp},(_,i)=>{const n=i+1,nl=propBj==="sem_juros"?propBp:propBj==="com_juros"?0:propBi;const sj=n<=nl,pc=propBj==="combinado"?Math.max(0,n-nl):sj?0:n;const t=sj?bBase2:bBase2*(1+0.012*pc);return{n,p:t/n,sj,t};})
                :[];
              const nomes={pix:"PIX",dinheiro:"Dinheiro",credito:"Cartão de crédito",boleto:"Boleto parcelado"};
              return(
                <div key={idx} style={{marginBottom:10,border:"1px solid "+BORDER,borderRadius:4,overflow:"hidden",background:"#fff"}}>
                  <div style={{padding:"10px 14px",background:"#F5F2EC",borderBottom:"1px solid "+BORDER,display:"flex",justifyContent:"space-between",alignItems:"center"}}>
                    <span style={{fontSize:13,fontWeight:700,color:"#1C1410"}}>{proc.nome}</span>
                    <div>
                      {dp2>0?(<><span style={{fontSize:12,color:"#9A8060",textDecoration:"line-through"}}>{fmt(vb2)}</span><span style={{fontSize:10,color:"#9A8060",margin:"0 4px"}}>{dp2}%</span></>):null}<span style={{fontSize:13,fontWeight:700,color:GOLD_DARK}}>{fmt(vf2)}</span>
                    </div>
                  </div>
                  {/* Entrada individual */}
                  {propEntrada&&propEntradaValor>0&&(
                    <div style={{padding:"8px 14px",fontSize:12,color:GOLD_DARK,borderBottom:"1px solid "+BORDER,background:GOLD_PALE}}>
                      <div style={{display:"flex",justifyContent:"space-between"}}><span style={{fontWeight:700}}>Entrada</span><span style={{fontWeight:700}}>{fmt2(propEntradaValor)}{propEntradaTipo==="pct"?" ("+prop.entradaVal+"%)":""}</span></div>
                      <div style={{display:"flex",justifyContent:"space-between",marginTop:2,fontSize:11,color:"#9A8060"}}><span>Valor remanescente</span><span>{fmt2(propSaldo)}</span></div>
                    </div>
                  )}
                  {/* À vista */}
                  {prop.fc&&(prop.fc.includes("pix")||prop.fc.includes("dinheiro"))&&(
                    <div style={{padding:"8px 14px",fontSize:12,color:"#5C4A2A",borderBottom:tCpf.length||bLs.length?"1px solid "+BORDER:"none"}}>
                      {[prop.fc.includes("pix")&&"PIX",prop.fc.includes("dinheiro")&&"Dinheiro"].filter(Boolean).join(" · ")} — {fmt(propEntrada&&propEntradaValor>0?propSaldo:vf2)}
                    </div>
                  )}
                  {/* Crédito */}
                  {tCpf.length>0&&(
                    <div style={{borderBottom:bLs.length?"1px solid "+BORDER:"none"}}>
                      <div style={{padding:"7px 14px 4px",fontSize:11,fontWeight:700,color:"#1C1410"}}>Cartão de crédito{propCi>0&&<span style={{fontWeight:400,color:"#9A8060",marginLeft:4}}>até {propCi}x sem juros</span>}</div>
                      {(()=>{const m=Math.ceil(tCpf.length/2),c1=tCpf.slice(0,m),c2=tCpf.slice(m);const rr=(r,i,last)=>{const sj=r.n>1&&r.n<=propCi,p=sj?vf2/r.n:r.parcela,t=sj?vf2:r.total;return(<div key={r.n} style={{display:"flex",gap:6,padding:"4px 14px",background:i%2===0?"#fff":CREAM,borderBottom:last?"none":"1px solid "+BORDER}}><span style={{fontSize:10,fontWeight:700,color:"#1C1410",minWidth:28}}>{r.n===1?"Àvista":r.n+"x"}</span><span style={{fontSize:10,color:GOLD_DARK,fontWeight:600,flex:1}}>{r.n===1?fmt(vb2):fmt(p)}</span><span style={{fontSize:9,color:sj&&r.n>1?GOLD_DARK:"#9A8060"}}>{r.n===1?"":sj?"s/j":"tot "+fmt(t)}</span></div>);};return(<div style={{display:"grid",gridTemplateColumns:"1fr 1fr",borderTop:"1px solid "+BORDER}}><div style={{borderRight:"1px solid "+BORDER}}>{c1.map((r,i)=>rr(r,i,i===c1.length-1))}</div><div>{c2.map((r,i)=>rr(r,i,i===c2.length-1))}</div></div>);})()}
                    </div>
                  )}
                  {/* Boleto */}
                  {bLs.length>0&&(
                    <div>
                      <div style={{padding:"7px 14px 4px",fontSize:11,fontWeight:700,color:"#1C1410"}}>Boleto parcelado</div>
                      {(()=>{const m=Math.ceil(bLs.length/2),c1=bLs.slice(0,m),c2=bLs.slice(m);const rb=(l,i,last)=>(<div key={l.n} style={{display:"flex",gap:6,padding:"4px 14px",background:i%2===0?"#fff":CREAM,borderBottom:last?"none":"1px solid "+BORDER}}><span style={{fontSize:10,fontWeight:700,color:"#1C1410",minWidth:28}}>{l.n+"x"}</span><span style={{fontSize:10,color:GOLD_DARK,fontWeight:600,flex:1}}>{fmt(l.p)}</span><span style={{fontSize:9,color:l.sj?GOLD_DARK:"#9A8060"}}>{l.sj?"s/j":"tot "+fmt(l.t)}</span></div>);return(<div style={{display:"grid",gridTemplateColumns:"1fr 1fr",borderTop:"1px solid "+BORDER}}><div style={{borderRight:"1px solid "+BORDER}}>{c1.map((l,i)=>rb(l,i,i===c1.length-1))}</div><div>{c2.map((l,i)=>rb(l,i,i===c2.length-1))}</div></div>);})()}
                    </div>
                  )}
                  {prop.obs&&<div style={{padding:"5px 14px 8px",fontSize:10,color:"#9A8060",fontStyle:"italic"}}>{prop.obs}</div>}
                </div>
              );
            })}
          </div>
        )}

      {(modoRel==="soma"||modoRel==="ambos")&&<div style={{background:"#fff",border:"1px solid "+BORDER,borderRadius:4,overflow:"hidden",marginTop:4}}>
        <div style={{padding:"16px 22px",borderBottom:"2px solid "+GOLD,display:"flex",alignItems:"center",justifyContent:"space-between"}}>
          <div style={{display:"flex",alignItems:"center",gap:10}}>
            <LogoIntegra cor="roxo" altura={38}/>
          </div>
          <div style={{textAlign:"right"}}><div style={{fontSize:9,color:GOLD,letterSpacing:1.5,textTransform:"uppercase"}}>Proposta de Investimento</div></div>
        </div>
        <div style={{padding:"18px 22px"}}>
          <div style={{fontSize:9,letterSpacing:2.5,textTransform:"uppercase",color:GOLD_DARK,fontWeight:700,marginBottom:14}}>Formas de pagamento disponíveis</div>
          {entrada && entradaValor>0 && (
            <div style={{padding:"12px 14px",background:GOLD_PALE,border:"1px solid "+GOLD,borderRadius:3,marginBottom:12}}>
              <div style={{fontSize:9,letterSpacing:2,textTransform:"uppercase",color:GOLD_DARK,fontWeight:700,marginBottom:6}}>Condições de Pagamento</div>
              <div style={{display:"flex",justifyContent:"space-between",fontSize:12,marginBottom:3}}><span style={{color:GOLD_DARK,fontWeight:700}}>Entrada</span><span style={{color:GOLD_DARK,fontWeight:700}}>{fmt2(entradaValor)}{entradaTipo==="pct"?" ("+entradaVal+"%)":""}</span></div>
              <div style={{display:"flex",justifyContent:"space-between",fontSize:12}}><span style={{color:"#5C4A2A"}}>{saldoTipo==="entrega"?"Saldo na entrega":"Saldo a parcelar"}</span><span style={{color:"#1C1410",fontWeight:600}}>{fmt2(saldo)}</span></div>
            </div>
          )}
          <div style={{display:"flex",flexDirection:"column",gap:8}}>
            {avGrupo&&(
              <div style={{display:"flex",alignItems:"stretch",border:"1px solid "+BORDER,borderRadius:3,overflow:"hidden"}}>
                <div style={{width:4,background:GOLD,flexShrink:0}}/>
                <div style={{flex:1,padding:"12px 16px"}}>
                  <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:3}}><span style={{fontSize:14}}>{avIcons}</span><span style={{fontSize:13,fontWeight:700,color:"#1C1410"}}>{avLabel}</span></div>
                  {entrada&&entradaValor>0&&saldoTipo==="parcelado"
                  ?<div style={{fontSize:13,fontWeight:600,color:GOLD_DARK}}>{fmt(saldo)} (saldo após entrada)</div>
                  :descPct>0?(<><div style={{fontSize:12,color:"#9A8060"}}>{fmt(valorBase)} à vista</div><div style={{fontSize:12,fontWeight:700,color:GOLD_DARK}}>Com {descPct}% de desconto: {fmt(valorFinal)}</div></>)
                  :<div style={{fontSize:13,fontWeight:600,color:GOLD_DARK}}>{fmt(valorFinal)} à vista</div>}
                </div>
              </div>
            )}
            {formasChecked.includes("credito")&&(()=>{
              return(
                <div style={{border:"1px solid "+BORDER,borderRadius:3,overflow:"hidden"}}>
                  <div style={{borderLeft:"4px solid "+GOLD}}>
                    <div style={{padding:"12px 16px 8px",borderBottom:"1px solid "+BORDER,display:"flex",alignItems:"center",gap:8,background:"#fff"}}>
                      <span style={{fontSize:15}}>💳</span><span style={{fontSize:13,fontWeight:700,color:"#1C1410"}}>Cartão de crédito</span>
                      {nIsentoCredito>0&&<span style={{fontSize:10,color:GOLD_DARK,background:GOLD_PALE,padding:"2px 8px",borderRadius:10}}>até {nIsentoCredito}x sem juros</span>}
                    </div>
                    {tabelaCredito.map((r,i)=>{
                      const sj=r.n>1&&r.n<=nIsentoCredito,parc=sj?creditoBase/r.n:r.parcela,tot=sj?creditoBase:r.total;
                      return(<div key={r.n} style={{display:"grid",gridTemplateColumns:"50px 1fr 1fr",padding:"7px 16px",background:i%2===0?"#fff":CREAM,borderBottom:i<tabelaCredito.length-1?"1px solid "+BORDER:"none"}}>
                        <span style={{fontSize:12,fontWeight:700,color:"#1C1410"}}>{r.n===1?"À vista":r.n+"x"}</span>
                        <span style={{fontSize:12,color:GOLD_DARK,fontWeight:600}}>{r.n===1?fmt(creditoBase):fmt(parc)}</span>
                        <span style={{fontSize:10,color:sj&&r.n>1?"#4CAF50":r.juros>0&&!sj?"#E57373":"#9A8060"}}>{r.n===1?"—":sj?"sem juros":"total "+fmt(tot)}</span>
                      </div>);
                    })}
                  </div>
                </div>
              );
            })()}
            {FORMAS.filter(f=>formasChecked.includes(f.id)).map(f=>{
              if(f.id==="credito") return null;
              const maisAv=[temPix,temDin,temBolAv,temDeb].filter(Boolean).length>=2;
              if(maisAv&&(f.id==="pix"||f.id==="dinheiro"||f.id==="debito")) return null;
              if(maisAv&&f.id==="boleto"&&boletoModo==="avista") return null;
              if(f.id==="boleto"&&boletoModo==="parcelado"){
                const bBase=(entrada&&entradaValor>0&&saldoTipo==="parcelado")?saldo:valorFinal;
                const nLim=boletoJuros==="sem_juros"?nBoleto:boletoJuros==="com_juros"?0:parseInt(boletoIsento)||0;
                const linhas=Array.from({length:nBoleto},(_,i)=>{
                  const n=i+1,sj=n<=nLim,pc=boletoJuros==="combinado"?Math.max(0,n-nLim):sj?0:n;
                  const tot=sj?bBase:bBase*(1+0.012*pc),parc=n===1?bBase:tot/n;
                  return{n,parc,sj,total:n===1?bBase:tot};
                });
                return(
                  <div key={f.id} style={{border:"1px solid "+BORDER,borderRadius:3,overflow:"hidden"}}>
                    <div style={{borderLeft:"4px solid "+GOLD}}>
                      <div style={{padding:"12px 16px 8px",borderBottom:"1px solid "+BORDER,display:"flex",alignItems:"center",gap:8,background:"#fff"}}>
                        <span style={{fontSize:15}}>📄</span><span style={{fontSize:13,fontWeight:700,color:"#1C1410"}}>Boleto parcelado</span>
                      </div>
                      {linhas.map((l,i)=>(
                        <div key={l.n} style={{display:"grid",gridTemplateColumns:"50px 1fr 1fr",padding:"7px 16px",background:i%2===0?"#fff":CREAM,borderBottom:i<linhas.length-1?"1px solid "+BORDER:"none"}}>
                          <span style={{fontSize:12,fontWeight:700,color:"#1C1410"}}>{l.n===1?"À vista":l.n+"x"}</span>
                          <div>
                            <div style={{fontSize:12,color:GOLD_DARK,fontWeight:600}}>{fmt(l.n===1?valorBase:l.parc)}</div>
                            {l.n===1&&descPct>0&&<div style={{fontSize:10,color:GOLD_DARK,fontWeight:700}}>Com {descPct}%: {fmt(valorFinal)}</div>}
                          </div>
                          <span style={{fontSize:10,color:l.sj||boletoJuros==="sem_juros"?"#4CAF50":"#9A8060"}}>{l.n===1?"—":l.sj||boletoJuros==="sem_juros"?"sem juros":"total "+fmt(l.total)}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              }
              let linha1="",linha2="";
              if(f.id==="dinheiro"||f.id==="pix"||f.id==="debito"){
                linha1=descPct>0?fmt(valorBase)+" à vista":fmt(valorFinal)+" à vista";
                if(descPct>0) linha2="Com "+descPct+"% de desconto: "+fmt(valorFinal);
                if(f.id==="debito") linha2=(descPct>0?"Com "+descPct+"% de desconto: "+fmt(valorFinal)+" · ":"")+"Taxa "+f.taxa+"% PagBank";
              } else if(f.id==="boleto"&&boletoModo==="avista"){
                linha1=descPct>0?fmt(valorBase)+" à vista":fmt(valorFinal)+" à vista";
                if(descPct>0) linha2="Com "+descPct+"% de desconto: "+fmt(valorFinal);
              }
              return(
                <div key={f.id} style={{display:"flex",alignItems:"stretch",border:"1px solid "+BORDER,borderRadius:3,overflow:"hidden"}}>
                  <div style={{width:4,background:GOLD,flexShrink:0}}/>
                  <div style={{flex:1,padding:"12px 16px"}}>
                    <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:3}}><span style={{fontSize:15}}>{f.icon}</span><span style={{fontSize:13,fontWeight:700,color:"#1C1410"}}>{f.label}</span></div>
                    {descPct>0&&linha2&&!linha2.includes("Taxa")?(<><div style={{fontSize:12,color:"#9A8060"}}>{linha1}</div><div style={{fontSize:12,fontWeight:700,color:GOLD_DARK}}>{linha2}</div></>)
                    :(<><div style={{fontSize:13,fontWeight:600,color:GOLD_DARK}}>{linha1}</div>{linha2&&<div style={{fontSize:10,color:"#9A8060",marginTop:2}}>{linha2}</div>}</>)}
                  </div>
                </div>
              );
            })}
          </div>
          <div style={{borderTop:"1px solid "+BORDER,marginTop:20,paddingTop:14,fontSize:10,color:"#9A8060",fontStyle:"italic"}}>
            www.odontologiaintegra.com.br · WhatsApp (48) 98404-2890 · (48) 3234-1002
          </div>
        </div>
      </div>}
      </div>
    );
  };

  return(
    <div style={{maxWidth:620,margin:"0 auto",padding:"20px 16px 40px"}}>
      <div style={{display:"flex",gap:8,marginBottom:20}}>
        {[["calc","⚙️ Calculadora"]].map(([t,l])=>(
          <div key={t} onClick={()=>setTab(t)} style={{padding:"7px 16px",borderRadius:20,fontSize:11,cursor:"pointer",background:tab===t?GOLD:"#fff",color:tab===t?"#fff":GOLD_DARK,border:"1.5px solid "+(tab===t?GOLD_DARK:BORDER),fontWeight:tab===t?700:400}}>{l}</div>
        ))}
      </div>
      {p4State && (
        <div style={{fontSize:12,color:PURPLE,marginBottom:14,padding:"14px 18px",background:"#F3EDF6",border:"1.5px solid "+PURPLE_LIGHT,borderRadius:10,lineHeight:1.7}}>
          <div style={{fontWeight:700,marginBottom:4,fontSize:13}}>ℹ️ Orçamento Geral</div>
          Esta calculadora configura o orçamento que soma todos os procedimentos selecionados. Para criar orçamentos individuais por procedimento, acesse a aba <strong>Plano de Tratamento</strong> e clique em <strong>"Formas de pagamento"</strong> no procedimento desejado.
        </div>
      )}
      {tab==="calc"&&<>
        <Card>
          <SectionTitle>Valor do Tratamento</SectionTitle>
          <div style={{display:"flex",alignItems:"baseline",gap:8}}>
            <span style={{fontSize:18,color:GOLD_DARK,fontWeight:700}}>R$</span>
            <input style={{...inp,fontSize:24,fontWeight:700,color:GOLD_DARK,border:"none",borderBottom:"2px solid "+GOLD,borderRadius:0,padding:"2px 0",width:"100%"}} value={valorBruto} onChange={e=>setValorBruto(e.target.value.replace(/[^0-9,.]/g,""))} placeholder="0,00"/>
          </div>
          {valorBase>0&&<div style={{fontSize:11,color:"#9A8060",marginTop:6}}>{fmt(valorBase)}</div>}
        </Card>
        <Card>
          <SectionTitle>Desconto à Vista</SectionTitle>
          <div style={{display:"flex",gap:6,flexWrap:"wrap"}}>
            {DESCONTOS.map(d=><Chip key={d.value} label={d.label} ativo={descSel===d.value} onClick={()=>setDescSel(d.value)}/>)}
          </div>
          {descSel===-1&&<div style={{display:"flex",alignItems:"center",gap:8,marginTop:10}}><input style={{...inp,width:70,textAlign:"center"}} value={descCustom} onChange={e=>setDescCustom(e.target.value.replace(/[^0-9.]/g,""))} placeholder="0"/><span style={{fontSize:13,color:"#5C4A2A"}}>%</span></div>}
          {descPct>0&&valorBase>0&&<div style={{marginTop:12,padding:"10px 14px",background:GOLD_PALE,border:"1px solid "+GOLD,borderRadius:3,display:"flex",justifyContent:"space-between"}}><span style={{fontSize:11,color:GOLD_DARK}}>Economia de {fmt(descVal)}</span><span style={{fontSize:15,fontWeight:700,color:GOLD_DARK}}>{fmt(valorFinal)}</span></div>}
        </Card>
        {/* Entrada */}
      <Card>
        <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:entrada?14:0}}>
          <SectionTitle>Entrada</SectionTitle>
          <div onClick={()=>setEntrada(!entrada)} style={{
            width:44,height:24,borderRadius:12,cursor:"pointer",
            background:entrada?GOLD:"#D0C8B8",position:"relative",transition:"all 0.2s",flexShrink:0,marginLeft:10,marginBottom:14,
          }}>
            <div style={{position:"absolute",top:2,left:entrada?20:2,width:20,height:20,borderRadius:"50%",background:"#fff",transition:"all 0.2s"}}/>
          </div>
        </div>
        {entrada && <>
          <div style={{display:"flex",gap:8,marginBottom:12}}>
            {[["pct","Percentual (%)"],["fixo","Valor fixo"]].map(([t,l])=>(
              <div key={t} onClick={()=>setEntradaTipo(t)} style={{padding:"6px 14px",borderRadius:20,fontSize:11,cursor:"pointer",border:"1.5px solid "+(entradaTipo===t?GOLD_DARK:BORDER),background:entradaTipo===t?GOLD_PALE:"#fff",color:entradaTipo===t?GOLD_DARK:"#5C4A2A",fontWeight:entradaTipo===t?700:400}}>{l}</div>
            ))}
          </div>
          <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:12}}>
            <span style={{fontSize:13,color:GOLD_DARK,fontWeight:600}}>{entradaTipo==="pct"?"%" :"R$"}</span>
            <input style={{...inp,width:100,fontSize:16,fontWeight:700,color:GOLD_DARK}} value={entradaVal} onChange={e=>setEntradaVal(e.target.value.replace(/[^0-9,.]/g,""))} placeholder={entradaTipo==="pct"?"30":"0,00"}/>
            {entradaTipo==="pct" && valorFinal>0 && <span style={{fontSize:12,color:"#9A8060"}}>= {fmt(entradaValor)}</span>}
          </div>
          {valorFinal>0 && entradaValor>0 && (
            <div style={{padding:"10px 14px",background:GOLD_PALE,border:"1px solid "+GOLD,borderRadius:3,marginBottom:12}}>
              <div style={{display:"flex",justifyContent:"space-between",fontSize:12}}>
                <span style={{color:GOLD_DARK,fontWeight:600}}>Entrada</span>
                <span style={{color:GOLD_DARK,fontWeight:700}}>{fmt(entradaValor)}</span>
              </div>
              <div style={{display:"flex",justifyContent:"space-between",fontSize:12,marginTop:4}}>
                <span style={{color:"#5C4A2A"}}>Saldo restante</span>
                <span style={{color:"#1C1410",fontWeight:600}}>{fmt(saldo)}</span>
              </div>
            </div>
          )}
          <div style={{marginBottom:4}}>
            <div style={{fontSize:9,letterSpacing:2,textTransform:"uppercase",color:GOLD_DARK,fontWeight:700,marginBottom:8}}>Saldo pago</div>
            <div style={{display:"flex",gap:6}}>
              {[["parcelado","Parcelado"],["entrega","Na entrega"]].map(([t,l])=>(
                <div key={t} onClick={()=>setSaldoTipo(t)} style={{padding:"6px 14px",borderRadius:20,fontSize:11,cursor:"pointer",border:"1.5px solid "+(saldoTipo===t?GOLD_DARK:BORDER),background:saldoTipo===t?GOLD_PALE:"#fff",color:saldoTipo===t?GOLD_DARK:"#5C4A2A",fontWeight:saldoTipo===t?700:400}}>{l}</div>
              ))}
            </div>
            {saldoTipo==="entrega" && saldo>0 && (
              <div style={{marginTop:10,padding:"10px 14px",background:"#3D1F4E",borderRadius:3}}>
                <div style={{fontSize:9,letterSpacing:2,textTransform:"uppercase",color:GOLD_LIGHT,marginBottom:6}}>Resumo</div>
                <div style={{display:"flex",justifyContent:"space-between",fontSize:11,color:"rgba(255,255,255,0.7)"}}>
                  <span>Entrada</span><span>{fmt(entradaValor)}</span>
                </div>
                <div style={{display:"flex",justifyContent:"space-between",fontSize:11,color:GOLD_LIGHT,fontWeight:700,marginTop:4,paddingTop:4,borderTop:"1px solid rgba(255,255,255,0.15)"}}>
                  <span>Na entrega do trabalho</span><span>{fmt(saldo)}</span>
                </div>
              </div>
            )}
          </div>
        </>}
      </Card>

      <Card>
          <SectionTitle>Formas de Pagamento</SectionTitle>
          <div style={{display:"flex",flexDirection:"column",gap:6}}>
            {FORMAS.map(f=>{
              const checked=formasChecked.includes(f.id),ativo=formaAtiva===f.id;
              return(<div key={f.id} style={{padding:"12px 16px",borderRadius:3,border:"1.5px solid "+(ativo?GOLD_DARK:checked?GOLD_LIGHT:BORDER),background:ativo?GOLD_PALE:checked?"#FFFDF7":"#fff",display:"flex",alignItems:"center",justifyContent:"space-between",transition:"all 0.15s"}}>
                <div onClick={()=>toggleForma(f.id)} style={{display:"flex",alignItems:"center",gap:10,flex:1,cursor:"pointer"}}>
                  <span style={{fontSize:18}}>{f.icon}</span>
                  <span style={{fontSize:13,fontWeight:checked?700:500,color:checked?GOLD_DARK:"#1C1410"}}>{f.label}</span>
                  {f.id==="debito"&&<span style={{fontSize:10,color:"#9A8060"}}>taxa {f.taxa}% PagBank</span>}
                  {f.id==="credito"&&<span style={{fontSize:10,color:"#9A8060"}}>4,99% + juros 3,49% a.m.</span>}
                </div>
                {checked
                  ?<div style={{display:"flex",alignItems:"center",gap:8}}><span style={{color:GOLD_DARK,fontWeight:700}}>✓</span><div onClick={e=>{e.stopPropagation();desmarcarForma(f.id);}} style={{fontSize:10,color:"#9A8060",cursor:"pointer",padding:"2px 6px",border:"1px solid "+BORDER,borderRadius:10}}>✕</div></div>
                  :<span style={{fontSize:10,color:"#9A8060"}}>selecionar</span>}
              </div>);
            })}
          </div>
          {formaAtiva==="boleto"&&(
            <div style={{marginTop:14,padding:"14px 16px",background:CREAM,border:"1px solid "+BORDER,borderRadius:3}}>
              <div style={{display:"flex",gap:6,marginBottom:14}}>
                {[["avista","À vista"],["parcelado","Parcelado"]].map(([m,l])=>(
                  <div key={m} onClick={()=>setBoletoModo(m)} style={{padding:"6px 16px",borderRadius:20,fontSize:11,cursor:"pointer",border:"1.5px solid "+(boletoModo===m?GOLD_DARK:BORDER),background:boletoModo===m?GOLD_PALE:"#fff",color:boletoModo===m?GOLD_DARK:"#5C4A2A",fontWeight:boletoModo===m?700:400}}>{l}</div>
                ))}
              </div>
              {boletoModo==="avista"&&valorFinal>0&&(
                <div style={{background:"#3D1F4E",borderRadius:3,padding:"14px 16px"}}>
                  <div style={{fontSize:9,letterSpacing:2,textTransform:"uppercase",color:GOLD_LIGHT,marginBottom:8}}>Resumo</div>
                  <div style={{fontFamily:"Georgia",fontSize:26,fontWeight:700,color:"#fff"}}>{fmt(valorFinal)}</div>
                  <div style={{fontSize:11,color:GOLD_LIGHT,marginTop:8}}>✦ Sem taxas · 100% para a clínica</div>
                </div>
              )}
              {boletoModo==="parcelado"&&<>
                <div style={{fontSize:9,letterSpacing:2,textTransform:"uppercase",color:GOLD_DARK,fontWeight:700,marginBottom:8}}>Parcelas</div>
                <div style={{display:"flex",gap:5,flexWrap:"wrap",marginBottom:10}}>
                  {[2,3,4,5,6,8,10,12,15,18,24].map(n=>(
                    <div key={n} onClick={()=>setBoletoParc(String(n))} style={{width:34,height:34,borderRadius:"50%",display:"flex",alignItems:"center",justifyContent:"center",border:"1.5px solid "+(nBoleto===n?GOLD_DARK:BORDER),background:nBoleto===n?GOLD:"#fff",color:nBoleto===n?"#fff":"#5C4A2A",fontSize:11,cursor:"pointer"}}>{n}</div>
                  ))}
                  <input style={{...inp,width:50,textAlign:"center",padding:"4px 8px"}} value={boletoParc} onChange={e=>setBoletoParc(e.target.value.replace(/[^0-9]/g,""))}/>
                </div>
                <div style={{marginBottom:10}}>
                  <div style={{fontSize:9,color:"#9A8060",marginBottom:4}}>Mostrar apenas parcelas específicas (separar por vírgula, vazio = todas)</div>
                  <input style={{...inp,width:"100%",padding:"6px 10px",fontSize:11}} defaultValue={bpSel||""} onChange={e=>{const v=e.target.value.replace(/[^0-9,]/g,"");setBpSel(v);}} onBlur={e=>setBpSel(e.target.value.replace(/[^0-9,]/g,""))} placeholder="Ex: 6,12,18"/>
                </div>
                <div style={{fontSize:9,letterSpacing:2,textTransform:"uppercase",color:GOLD_DARK,fontWeight:700,marginBottom:8}}>Modalidade</div>
                <div style={{display:"flex",gap:6,flexWrap:"wrap",marginBottom:12}}>
                  {[["sem_juros","Sem juros"],["com_juros","Com juros 1,2% a.m."],["combinado","Combinado"]].map(([m,l])=>(
                    <div key={m} onClick={()=>setBoletoJuros(m)} style={{padding:"6px 14px",borderRadius:20,fontSize:11,cursor:"pointer",border:"1.5px solid "+(boletoJuros===m?GOLD_DARK:BORDER),background:boletoJuros===m?GOLD_PALE:"#fff",color:boletoJuros===m?GOLD_DARK:"#5C4A2A",fontWeight:boletoJuros===m?700:400}}>{l}</div>
                  ))}
                </div>
                {boletoJuros==="combinado"&&(
                  <div style={{padding:"10px 12px",background:"#fff",border:"1px solid "+BORDER,borderRadius:3,marginBottom:12}}>
                    <div style={{fontSize:11,color:"#5C4A2A",marginBottom:8}}>Até quantas parcelas sem juros?</div>
                    <div style={{display:"flex",alignItems:"center",gap:8}}>
                      <input type="number" min="1" max="24" value={boletoIsento} onChange={e=>setBoletoIsento(e.target.value.replace(/[^0-9]/g,""))} style={{...inp,width:70,padding:"7px 10px",fontSize:14,fontWeight:700,textAlign:"center"}}/>
                      <span style={{fontSize:11,color:"#9A8060"}}>parcelas</span>
                    </div>
                    <div style={{fontSize:10,color:"#9A8060",marginTop:6}}>Até {boletoIsento}x sem juros · demais com 1,2% a.m.</div>
                  </div>
                )}
                {/* Toggle aplicar desconto no boleto */}
                {descPct>0&&(
                  <div style={{marginTop:8,display:"flex",alignItems:"center",justifyContent:"space-between",padding:"8px 12px",background:CREAM,border:"1px solid "+BORDER,borderRadius:3}}>
                    <span style={{fontSize:11,color:"#5C4A2A"}}>Aplicar desconto ({descPct}%) no boleto</span>
                    <div onClick={()=>setBoletoComDesconto&&setBoletoComDesconto(!boletoComDesconto)} style={{width:36,height:20,borderRadius:10,background:boletoComDesconto?GOLD:"#ccc",cursor:"pointer",position:"relative",transition:"all 0.2s"}}>
                      <div style={{position:"absolute",top:2,left:boletoComDesconto?16:2,width:16,height:16,borderRadius:"50%",background:"#fff",transition:"all 0.2s"}}/>
                    </div>
                  </div>
                )}
                {/* Toggle ocultar total boleto */}
                <div style={{marginTop:10,display:"flex",alignItems:"center",justifyContent:"space-between",padding:"8px 12px",background:CREAM,border:"1px solid "+BORDER,borderRadius:3}}>
                  <span style={{fontSize:11,color:"#5C4A2A"}}>Mostrar total no relatório</span>
                  <div onClick={()=>setBt(!bt)} style={{width:36,height:20,borderRadius:10,background:bt?GOLD:"#ccc",cursor:"pointer",position:"relative",transition:"all 0.2s"}}>
                    <div style={{position:"absolute",top:2,left:bt?16:2,width:16,height:16,borderRadius:"50%",background:"#fff",transition:"all 0.2s"}}/>
                  </div>
                </div>
                {valorFinal>0&&nBoleto>0&&(()=>{
                  const b=calcBoleto();
                  const desc=boletoJuros==="sem_juros"?"Sem juros":boletoJuros==="com_juros"?"Juros 1,2% a.m.":"Primeiras "+boletoIsento+"x sem juros";
                  return(<div style={{background:"#3D1F4E",borderRadius:3,padding:"14px 16px"}}>
                    <div style={{fontSize:9,letterSpacing:2,textTransform:"uppercase",color:GOLD_LIGHT,marginBottom:8}}>Resumo</div>
                    <div style={{display:"flex",alignItems:"baseline",gap:8,marginBottom:6}}><span style={{fontFamily:"Georgia",fontSize:26,fontWeight:700,color:"#fff"}}>{nBoleto}x</span><span style={{fontFamily:"Georgia",fontSize:18,fontWeight:700,color:GOLD_LIGHT}}>{fmt(b.parcela)}</span></div>
                    <div style={{fontSize:10,color:GOLD_LIGHT,opacity:0.8,marginBottom:10}}>{desc}</div>
                    {[b.juros>0&&["Juros paciente","+"+fmt(b.juros)],["Total paciente",fmt(b.total)],["Líquido clínica",fmt(valorFinal)]].filter(Boolean).map(([l,v],i,arr)=>(
                      <div key={i} style={{display:"flex",justifyContent:"space-between",fontSize:11,color:i===arr.length-1?GOLD_LIGHT:"rgba(255,255,255,0.7)",fontWeight:i===arr.length-1?700:400,paddingTop:i===arr.length-1?8:0,borderTop:i===arr.length-1?"1px solid rgba(255,255,255,0.15)":undefined}}><span>{l}</span><span>{v}</span></div>
                    ))}
                  </div>);
                })()}
              </>}
            </div>
          )}
          {formaAtiva==="credito"&&valorBase>0&&(
            <div style={{marginTop:14,padding:"14px 16px",background:CREAM,border:"1px solid "+BORDER,borderRadius:3}}>
              {descPct>0&&<div style={{marginBottom:12,padding:"8px 12px",background:"#FFF8DC",border:"1px solid #FFD700",borderRadius:3,fontSize:11,color:"#7A6020"}}>⚠️ Desconto não se aplica ao crédito — valor: {fmt(valorBase)}</div>}

              {/* Modo cobrar / receber */}
              <div style={{display:"flex",marginBottom:14,border:"1px solid "+BORDER,borderRadius:3,overflow:"hidden"}}>
                {[["cobrar","Quanto vou cobrar"],["receber","Quanto quero receber"]].map(([m,l])=>(
                  <div key={m} onClick={()=>{setModoCred(m);setValorCobrarInput("");}} style={{flex:1,padding:"10px",textAlign:"center",fontSize:11,fontWeight:700,cursor:"pointer",background:modoCred===m?GOLD_DARK:"#fff",color:modoCred===m?"#fff":"#9A8060",transition:"all 0.15s"}}>
                    {l}
                  </div>
                ))}
              </div>

              {/* Input valor (no modo receber) */}
              {modoCred==="receber"&&(
                <div style={{marginBottom:14}}>
                  <div style={{fontSize:9,letterSpacing:2,textTransform:"uppercase",color:GOLD_DARK,fontWeight:700,marginBottom:6}}>Valor líquido que precisa receber</div>
                  <div style={{display:"flex",alignItems:"center",gap:8,padding:"10px 12px",background:"#fff",border:"1px solid "+GOLD,borderRadius:3}}>
                    <span style={{fontSize:14,color:GOLD_DARK,fontWeight:700}}>R$</span>
                    <input style={{flex:1,fontSize:18,fontWeight:700,color:GOLD_DARK,border:"none",outline:"none",background:"transparent",fontFamily:"inherit"}} value={valorCobrarInput} onChange={e=>setValorCobrarInput(e.target.value.replace(/[^0-9,]/g,""))} placeholder="0,00"/>
                  </div>
                  {valorCobrarInput&&tabelaCredito[0]&&<div style={{fontSize:10,color:"#9A8060",marginTop:4}}>Para receber {fmt(baseCredInput)}, você cobrará {fmt(tabelaCredito[0].cobrado||tabelaCredito[0].total)} à vista</div>}
                </div>
              )}

              {/* Plano PagBank */}
              <div style={{marginBottom:14}}>
                <div style={{fontSize:9,letterSpacing:2,textTransform:"uppercase",color:GOLD_DARK,fontWeight:700,marginBottom:8}}>Plano PagBank</div>
                <div style={{display:"flex",gap:6,marginBottom:8}}>
                  {Object.entries(PLANOS_PAGSEGURO).map(([key,p])=>(
                    <div key={key} onClick={()=>setPlano(key)} style={{flex:1,padding:"10px 12px",borderRadius:3,cursor:"pointer",border:"2px solid "+(plano===key?GOLD_DARK:BORDER),background:plano===key?GOLD_PALE:"#fff"}}>
                      <div style={{display:"flex",alignItems:"center",gap:6,marginBottom:2}}>
                        <div style={{width:8,height:8,borderRadius:"50%",background:plano===key?GOLD:"#ccc",flexShrink:0}}/>
                        <span style={{fontSize:11,fontWeight:700,color:plano===key?GOLD_DARK:"#5C4A2A"}}>{p.label}</span>
                        {key==="dias14"&&<span style={{fontSize:7,background:GOLD,color:"#fff",padding:"1px 5px",borderRadius:8,fontWeight:700}}>ATUAL</span>}
                      </div>
                      <div style={{fontSize:9,color:"#9A8060",paddingLeft:14}}>{p.jurosMes}% a.m. · taxa {p.taxaInt}%</div>
                    </div>
                  ))}
                </div>
                <VerificadorTaxas plano={plano}/>
              </div>

              {/* Quem paga os juros */}
              <div style={{marginBottom:14}}>
                <div style={{fontSize:9,letterSpacing:2,textTransform:"uppercase",color:GOLD_DARK,fontWeight:700,marginBottom:8}}>Juros pagos por</div>
                <div style={{display:"flex",gap:6}}>
                  {[["comprador","Paciente","Cliente paga os juros — você recebe o mesmo em todas as parcelas"],["vendedor","Clínica","Você absorve os juros — cliente paga valor fixo"]].map(([k,label,desc])=>(
                    <div key={k} onClick={()=>setQuemPaga(k)} style={{flex:1,padding:"10px 12px",borderRadius:3,cursor:"pointer",border:"2px solid "+(quemPaga===k?GOLD_DARK:BORDER),background:quemPaga===k?GOLD_PALE:"#fff"}}>
                      <div style={{fontSize:12,fontWeight:700,color:quemPaga===k?GOLD_DARK:"#5C4A2A",marginBottom:3}}>{label}</div>
                      <div style={{fontSize:9,color:"#9A8060",lineHeight:1.4}}>{desc}</div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Parcelas sem juros */}
              <div style={{fontSize:9,letterSpacing:2,textTransform:"uppercase",color:GOLD_DARK,fontWeight:700,marginBottom:8}}>Parcelas sem juros para o paciente</div>
              <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:14}}>
                <span style={{fontSize:11,color:"#5C4A2A"}}>Até</span>
                <input type="number" min="0" max="24" value={nIsentoCredito} onChange={e=>setCreditoIsento(e.target.value.replace(/[^0-9]/g,""))} style={{...inp,width:70,padding:"7px 10px",fontSize:14,fontWeight:700,textAlign:"center"}}/>
                <span style={{fontSize:11,color:"#5C4A2A"}}>parcelas sem juros</span>
                {nIsentoCredito>0 && <div onClick={()=>setCreditoIsento("0")} style={{fontSize:10,color:"#9A8060",cursor:"pointer",textDecoration:"underline",marginLeft:4}}>Nenhuma</div>}
              </div>
              <div style={{marginBottom:10}}>
                <div style={{fontSize:9,color:"#9A8060",marginBottom:4}}>Mostrar apenas parcelas específicas no relatório (separar por vírgula, vazio = todas)</div>
                <input style={{...inp,width:"100%",padding:"6px 10px",fontSize:11}} defaultValue={cpSel||""} onChange={e=>{const v=e.target.value.replace(/[^0-9,]/g,"");setCpSel(v);}} onBlur={e=>setCpSel(e.target.value.replace(/[^0-9,]/g,""))} placeholder="Ex: 1,6,12"/>
              </div>

              {/* Tabela */}
              <div style={{border:"1px solid "+BORDER,borderRadius:3,overflow:"hidden"}}>
                <div style={{display:"grid",gridTemplateColumns:"50px 1fr 1fr 1fr",background:"#3D1F4E",padding:"8px 14px"}}>
                  {["Parc.","Valor/parc.",quemPaga==="comprador"?"Total paciente":"Parcela fixa","Líquido clínica"].map(h=><div key={h} style={{fontSize:8,letterSpacing:1.5,textTransform:"uppercase",color:GOLD_LIGHT,fontWeight:600}}>{h}</div>)}
                </div>
                {tabelaCredito.map((r,i)=>{
                  const s=creditoParc===r.n;
                  const sj=r.n>1&&r.n<=nIsentoCredito;
                  const parc=sj?baseCredInput/r.n:r.parcela;
                  const tot=sj?baseCredInput:r.total;
                  return(<div key={r.n} onClick={()=>setCreditoParc(s?null:r.n)} style={{display:"grid",gridTemplateColumns:"50px 1fr 1fr 1fr",padding:"8px 14px",cursor:"pointer",background:s?GOLD_PALE:i%2===0?"#fff":CREAM,borderLeft:"3px solid "+(s?GOLD_DARK:"transparent"),borderBottom:i<tabelaCredito.length-1?"1px solid "+BORDER:"none"}}>
                    <span style={{fontSize:11,fontWeight:s?700:600,color:s?GOLD_DARK:"#1C1410"}}>{r.n===1?"Àvista":r.n+"x"}</span>
                    <span style={{fontSize:11,color:GOLD_DARK,fontWeight:s?700:500}}>{r.n===1?fmt(r.totalCliente||baseCredInput):fmt(parc)}</span>
                    <span style={{fontSize:10,color:sj&&r.n>1?GOLD_DARK:r.juros>0&&!sj?"#9A8060":"#9A8060"}}>{r.n===1?fmt(r.totalCliente||baseCredInput):sj?"sem juros":fmt(tot)}</span>
                    <span style={{fontSize:11,color:GOLD_DARK}}>{fmt(r.liquido)}</span>
                  </div>);
                })}
              </div>

              {/* Toggle mostrar total relatório */}
              <div style={{marginTop:10,display:"flex",alignItems:"center",justifyContent:"space-between",padding:"8px 12px",background:CREAM,border:"1px solid "+BORDER,borderRadius:3}}>
                <span style={{fontSize:11,color:"#5C4A2A"}}>Mostrar total no relatório</span>
                <div onClick={()=>setCt(!ct)} style={{width:36,height:20,borderRadius:10,background:ct?GOLD:"#ccc",cursor:"pointer",position:"relative",transition:"all 0.2s"}}>
                  <div style={{position:"absolute",top:2,left:ct?16:2,width:16,height:16,borderRadius:"50%",background:"#fff",transition:"all 0.2s"}}/>
                </div>
              </div>
            </div>
          )}
          {formaAtiva&&!["boleto","credito"].includes(formaAtiva)&&valorFinal>0&&(
            <div style={{marginTop:14,background:"#3D1F4E",borderRadius:3,padding:"14px 16px"}}>
              <div style={{fontSize:9,letterSpacing:2,textTransform:"uppercase",color:GOLD_LIGHT,marginBottom:8}}>Resumo</div>
              <div style={{fontFamily:"Georgia",fontSize:26,fontWeight:700,color:"#fff",marginBottom:10}}>{fmt(valorFinal)}</div>
              {FORMAS.find(f=>f.id===formaAtiva)?.taxa>0
                ?[["Taxa "+(FORMAS.find(f=>f.id===formaAtiva)?.label)+" ("+FORMAS.find(f=>f.id===formaAtiva)?.taxa+"%)", "−"+fmt(valorFinal*FORMAS.find(f=>f.id===formaAtiva).taxa/100)],["Líquido clínica",fmt(valorFinal*(1-FORMAS.find(f=>f.id===formaAtiva).taxa/100))]].map(([l,v],i)=>(
                  <div key={i} style={{display:"flex",justifyContent:"space-between",fontSize:11,color:i===1?GOLD_LIGHT:"rgba(255,255,255,0.7)",fontWeight:i===1?700:400,paddingTop:i===1?8:0,borderTop:i===1?"1px solid rgba(255,255,255,0.15)":undefined}}><span>{l}</span><span>{v}</span></div>
                ))
                :<div style={{fontSize:11,color:GOLD_LIGHT}}>✦ Sem taxas · 100% para a clínica</div>
              }
            </div>
          )}
        </Card>

        {/* Painel de resumo — propostas individuais */}
        {(()=>{
          const itensSepCalc = [...(p4State?.itens||[]).filter(it=>it.ativo&&it.proposta),...(p4State?.customProcs||[]).filter(it=>it.ativo&&it.proposta)];
          if(!itensSepCalc.length) return null;
          const totalAtivosP3 = ((p4State?.itens||[]).filter(i=>i.ativo).length) + ((p4State?.customProcs||[]).filter(i=>i.ativo).length);
          return(
            <Card>
              <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:12}}>
                <SectionTitle style={{margin:0}}>Propostas ({itensSepCalc.length})</SectionTitle>
                <div style={{display:"flex",gap:4}}>
                  {totalAtivosP3>1&&[["soma","Soma tudo"],["separado","Separado"],["ambos","Ambos"]].map(([k,l])=>(
                    <div key={k} onClick={()=>setModoRel&&setModoRel(k)} style={{padding:"5px 10px",borderRadius:20,cursor:"pointer",border:"1.5px solid "+(modoRel===k?GOLD_DARK:BORDER),background:modoRel===k?GOLD_PALE:"#fff",fontSize:10,fontWeight:modoRel===k?700:400,color:modoRel===k?GOLD_DARK:"#5C4A2A"}}>{l}</div>
                  ))}
                </div>
              </div>
              {(modoRel==="separado"||modoRel==="ambos"||totalAtivosP3<=1)?(
                <div style={{display:"flex",flexDirection:"column",gap:8}}>
                  {itensSepCalc.map((it,idx)=>{
                    const proc=(p4State?.procsBase||[]).find(p=>p.id===it.id)||{nome:it.nome||it.id};
                    const prop=it.proposta;
                    const vb2=parseFloat(String(prop.vb||0).replace(",","."))||0;
                    const dp2=prop.ds===-1?(parseFloat(prop.dc)||0):(prop.ds||0);
                    const vf2=dp2>0?vb2*(1-dp2/100):vb2;
                    const propPlano=prop.plano||"hora";
                    const propQuem=prop.quemPaga||"comprador";
                    const propCi=parseInt(prop.ci||"0");
                    const propCp=prop.cp?parseInt(prop.cp):null;
                    const propBp=parseInt(prop.bp||"6");
                    const propBj=prop.bj||"sem_juros";
                    const propBi2=parseInt(prop.bi||"3");
                    const propEntrada2=prop.entrada||false;
                    const propEntradaTipo2=prop.entradaTipo||"pct";
                    const propEntradaVal2=parseFloat(String(prop.entradaVal||"0").replace(",","."))||0;
                    const propEntradaValor2=propEntrada2?(propEntradaTipo2==="pct"?vb2*propEntradaVal2/100:propEntradaVal2):0;
                    const propSaldo2=propEntrada2?Math.max(0,vb2-propEntradaValor2):vf2;
                    const creditoBasePrev=(propEntrada2&&propEntradaValor2>0&&(prop.saldoTipo||"parcelado")==="parcelado")?propSaldo2:vb2;
                    const tCp2=(prop.fc&&prop.fc.includes("credito"))
                      ?[1,2,3,4,5,6,7,8,9,10,11,12].map(n=>{const r=calcCreditoPlano(creditoBasePrev,n,propPlano,propQuem);return{n,...r};})
                      :[];
                    const tCpf2=propCp?tCp2.filter(r=>r.n===1||r.n<=propCp):tCp2;
                    const bBaseC=(propEntrada2&&propEntradaValor2>0&&(prop.saldoTipo||"parcelado")==="parcelado")?propSaldo2:(prop.boletoComDesconto?vf2:vb2);
                    const bLs2=(prop.fc&&prop.fc.includes("boleto")&&(prop.bm||"avista")==="parcelado")
                      ?Array.from({length:propBp},(_,i)=>{const n=i+1,nl=propBj==="sem_juros"?propBp:propBj==="com_juros"?0:propBi2;const sj=n<=nl,pc=propBj==="combinado"?Math.max(0,n-nl):sj?0:n;const t=sj?bBaseC:bBaseC*(1+0.012*pc);return{n,p:t/n,sj,t};})
                      :[];
                    const formasList=[prop.fc&&prop.fc.includes("pix")&&"PIX",prop.fc&&prop.fc.includes("dinheiro")&&"Dinheiro",prop.fc&&prop.fc.includes("credito")&&"Cartão",prop.fc&&prop.fc.includes("boleto")&&"Boleto"].filter(Boolean).join(" · ");
                    return(
                      <div key={idx} style={{border:"1px solid "+BORDER,borderRadius:4,overflow:"hidden",background:"#fff"}}>
                        <div style={{padding:"8px 14px",background:"#F5F2EC",borderBottom:"1px solid "+BORDER,display:"flex",justifyContent:"space-between",alignItems:"center"}}>
                          <div>
                            <div style={{fontSize:12,fontWeight:700,color:"#1C1410"}}>{proc.nome}</div>
                            <div style={{fontSize:10,color:"#9A8060",marginTop:1}}>{formasList}</div>
                          </div>
                          <div style={{textAlign:"right"}}>
                            <div style={{display:"flex",alignItems:"center",gap:4}}>{dp2>0&&<><span style={{fontSize:11,color:"#9A8060",textDecoration:"line-through"}}>{fmt(vb2)}</span><span style={{fontSize:9,color:"#9A8060"}}>{dp2}%</span></>}<span style={{fontSize:13,fontWeight:700,color:GOLD_DARK}}>{fmt(vf2)}</span></div>
                            {dp2>0&&<div style={{fontSize:9,color:"#9A8060"}}>{dp2}% desc.</div>}
                          </div>
                        </div>
                        {/* Crédito resumo */}
                        {tCpf2.length>0&&(
                          <div style={{borderBottom:bLs2.length?"1px solid "+BORDER:"none"}}>
                            <div style={{padding:"6px 14px 3px",fontSize:10,fontWeight:700,color:"#1C1410"}}>Cartão de crédito{propCi>0&&<span style={{fontWeight:400,color:"#9A8060",marginLeft:4}}>até {propCi}x s/j</span>}</div>
                            {(()=>{const m=Math.ceil(tCpf2.length/2),c1=tCpf2.slice(0,m),c2=tCpf2.slice(m);const rr=(r,i,last)=>{const sj=r.n>1&&r.n<=propCi,p=sj?vf2/r.n:r.parcela,t=sj?vf2:r.total;return(<div key={r.n} style={{display:"flex",gap:6,padding:"3px 14px",background:i%2===0?"#fff":CREAM,borderBottom:last?"none":"1px solid "+BORDER}}><span style={{fontSize:10,fontWeight:700,color:"#1C1410",minWidth:28}}>{r.n===1?"À vista":r.n+"x"}</span><span style={{fontSize:10,color:GOLD_DARK,fontWeight:600,flex:1}}>{r.n===1?fmt(vb2):fmt(p)}</span><span style={{fontSize:9,color:sj&&r.n>1?GOLD_DARK:"#9A8060"}}>{r.n===1?"":sj?"s/j":"tot "+fmt(t)}</span></div>);};return(<div style={{display:"grid",gridTemplateColumns:"1fr 1fr",borderTop:"1px solid "+BORDER}}><div style={{borderRight:"1px solid "+BORDER}}>{c1.map((r,i)=>rr(r,i,i===c1.length-1))}</div><div>{c2.map((r,i)=>rr(r,i,i===c2.length-1))}</div></div>);})()}
                          </div>
                        )}
                        {/* Boleto resumo */}
                        {bLs2.length>0&&(
                          <div>
                            <div style={{padding:"6px 14px 3px",fontSize:10,fontWeight:700,color:"#1C1410"}}>Boleto parcelado</div>
                            {(()=>{const m=Math.ceil(bLs2.length/2),c1=bLs2.slice(0,m),c2=bLs2.slice(m);const rb=(l,i,last)=>(<div key={l.n} style={{display:"flex",gap:6,padding:"3px 14px",background:i%2===0?"#fff":CREAM,borderBottom:last?"none":"1px solid "+BORDER}}><span style={{fontSize:10,fontWeight:700,color:"#1C1410",minWidth:28}}>{l.n+"x"}</span><span style={{fontSize:10,color:GOLD_DARK,fontWeight:600,flex:1}}>{fmt(l.p)}</span><span style={{fontSize:9,color:l.sj?GOLD_DARK:"#9A8060"}}>{l.sj?"s/j":"tot "+fmt(l.t)}</span></div>);return(<div style={{display:"grid",gridTemplateColumns:"1fr 1fr",borderTop:"1px solid "+BORDER}}><div style={{borderRight:"1px solid "+BORDER}}>{c1.map((l,i)=>rb(l,i,i===c1.length-1))}</div><div>{c2.map((l,i)=>rb(l,i,i===c2.length-1))}</div></div>);})()}
                          </div>
                        )}
                      </div>
                    );
                  })}
                  <div style={{fontSize:10,color:"#9A8060",textAlign:"center",marginTop:4}}>Propostas configuradas no Plano · Edite clicando em "✓ Proposta própria" no procedimento</div>
                </div>
              ):(
                <div style={{padding:12,background:GOLD_PALE,border:"1px solid "+GOLD,borderRadius:3,textAlign:"center"}}>
                  <div style={{fontSize:11,color:GOLD_DARK,fontWeight:600}}>{itensSepCalc.length} procedimento(s) com proposta individual</div>
                  <div style={{fontSize:10,color:"#9A8060",marginTop:4}}>No modo "Soma tudo", a calculadora acima se aplica ao total. Troque para "Separado" para ver cada proposta.</div>
                </div>
              )}
            </Card>
          );
        })()}

      </>}

    </div>
  );
}

// ─── MÓDULO DE ARQUIVO DE RELATÓRIOS ─────────────────────────────────────────

const STORAGE_KEY = "integra_relatorios_v1";

function verificarDuplicata(p1) {
  const relatorios = carregarRelatorios();
  // Verificar se existe atendimento com mesmo paciente e mesma data de consulta
  return relatorios.find(r =>
    r.paciente === (p1.nome||"Sem nome") &&
    r.dataConsulta === (p1.dataConsulta||"")
  ) || null;
}

function salvarRelatorio(p1, p2, p3, p4State, sobrepor=false) {
  try {
    const relatorios = carregarRelatorios();
    const novo = {
      id: Date.now() + Math.floor(Math.random()*1000),
      data: new Date().toISOString(),
      paciente: p1.nome || "Sem nome",
      cpf: p1.cpf || "",
      telefone: p1.telefone || "",
      dataNasc: p1.dataNasc || "",
      responsavel: p1.responsavel || "",
      dataConsulta: p1.dataConsulta || "",
      valorTotal: parseFloat(p3.vb)||0,
      desconto: p3.ds||0,
      formas: p3.fc||[],
      temEntrada: p3.entrada||false,
      _p1: JSON.parse(JSON.stringify(p1)),
      _p2: JSON.parse(JSON.stringify(p2)),
      _p3: JSON.parse(JSON.stringify(p3)),
      _p4: p4State ? JSON.parse(JSON.stringify(p4State)) : null,
    };
    if(sobrepor) {
      const idx = relatorios.findIndex(r => r.paciente===novo.paciente && r.dataConsulta===novo.dataConsulta);
      if(idx >= 0) {
        relatorios[idx] = novo;
        localStorage.setItem(STORAGE_KEY, JSON.stringify(relatorios.slice(0,200)));
        return novo;
      }
    }
    relatorios.unshift(novo);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(relatorios.slice(0,200)));
    return novo;
  } catch(e) {
    console.error("Erro ao salvar:", e);
    alert("Erro ao salvar atendimento: " + e.message);
    return null;
  }
}

function carregarRelatorios() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY)||"[]"); } catch(e){ return []; }
}

function excluirRelatorio(id) {
  const lista = carregarRelatorios().filter(r=>r.id!==id);
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(lista)); } catch(e){}
}

// Aba "📁 Arquivo" desativada (dez/2026): pouco usada, já que os pacientes abrem pelos botões do topo.
// O componente continua aqui; para voltar com a aba, mude para true.
const ABA_ARQUIVO_ATIVA = false;
function Arquivo({onCarregar}) {
  const [lista, setLista] = useState([]);
  const [busca, setBusca] = useState("");
  const [filtroProcedimento, setFiltroProcedimento] = useState("");
  const [filtroForma, setFiltroForma] = useState("");
  const [filtroData, setFiltroData] = useState({de:"", ate:""});
  const [filtroValor, setFiltroValor] = useState({min:"", max:""});
  const [expandido, setExpandido] = useState(null);
  const [confirmExcluir, setConfirmExcluir] = useState(null);
  const [showLocalAvancado, setShowLocalAvancado] = useState(false);

  useEffect(()=>{ setLista(carregarRelatorios()); }, []);

  const dataFmt = d => d ? new Date(d+"T12:00:00").toLocaleDateString("pt-BR") : "—";
  const fmt2 = v => "R$ "+(v||0).toLocaleString("pt-BR",{minimumFractionDigits:2,maximumFractionDigits:2});

  // Todos os procedimentos e formas únicos para filtros
  const todosProcedimentos = [...new Set(lista.flatMap(r=>r.procedimentos||[]))].sort();
  const todasFormas = [...new Set(lista.flatMap(r=>r.formas||[]))].sort();

  const filtrados = lista.filter(r => {
    if (busca && !r.paciente.toLowerCase().includes(busca.toLowerCase()) && !r.cpf.includes(busca) && !r.telefone.includes(busca)) return false;
    if (filtroProcedimento && !(r.procedimentos||[]).includes(filtroProcedimento)) return false;
    if (filtroForma && !(r.formas||[]).includes(filtroForma)) return false;
    if (filtroData.de && r.dataConsulta < filtroData.de) return false;
    if (filtroData.ate && r.dataConsulta > filtroData.ate) return false;
    if (filtroValor.min && r.valorTotal < parseFloat(filtroValor.min)) return false;
    if (filtroValor.max && r.valorTotal > parseFloat(filtroValor.max)) return false;
    return true;
  });

  // Estatísticas dos filtrados
  const stats = {
    total: filtrados.length,
    valorMedio: filtrados.length ? filtrados.reduce((a,r)=>a+r.valorTotal,0)/filtrados.length : 0,
    valorTotal: filtrados.reduce((a,r)=>a+r.valorTotal,0),
    comEntrada: filtrados.filter(r=>r.temEntrada).length,
  };

  const limparFiltros = () => { setBusca(""); setFiltroProcedimento(""); setFiltroForma(""); setFiltroData({de:"",ate:""}); setFiltroValor({min:"",max:""}); };
  const temFiltro = busca||filtroProcedimento||filtroForma||filtroData.de||filtroData.ate||filtroValor.min||filtroValor.max;

  const [msgImport, setMsgImport] = useState(null);

  const importarJSON = () => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json";
    input.onchange = (e) => {
      const file = e.target.files[0];
      if(!file) return;
      const reader = new FileReader();
      reader.onload = (ev) => {
        try {
          const dados = JSON.parse(ev.target.result);
          const itens = Array.isArray(dados) ? dados : [dados];
          const relatorios = carregarRelatorios();
          const novos = itens.filter(item => item.id && item.paciente);
          const idsExist = new Set(relatorios.map(r=>r.id));
          const paraAdicionar = novos.filter(n=>!idsExist.has(n.id));
          const duplicados = novos.length - paraAdicionar.length;

          if(novos.length === 0) {
            setMsgImport({tipo:"erro", texto:"Arquivo não reconhecido. Use arquivos JSON exportados pelo sistema."});
            setTimeout(()=>setMsgImport(null), 4000);
            return;
          }

          // Se todos são duplicados, forçar re-importação com novo ID
          const finalParaAdd = paraAdicionar.length === 0 && duplicados > 0
            ? novos.map(n=>({...n, id: Date.now() + Math.random()}))
            : paraAdicionar;

          const nova = [...finalParaAdd, ...relatorios].slice(0,200);
          try { localStorage.setItem(STORAGE_KEY, JSON.stringify(nova)); } catch(e){}
          setLista(nova);
          setExpandido(finalParaAdd[0]?.id || null);

          let msg = finalParaAdd.length + " atendimento(s) importado(s)";
          if(duplicados > 0 && paraAdicionar.length > 0) msg += " · " + duplicados + " já existia(m)";
          if(duplicados > 0 && paraAdicionar.length === 0) msg += " (re-importado com novo ID)";
          setMsgImport({tipo:"ok", texto:msg});
          setTimeout(()=>setMsgImport(null), 4000);
        } catch(err) {
          setMsgImport({tipo:"erro", texto:"Arquivo inválido: " + err.message});
          setTimeout(()=>setMsgImport(null), 4000);
        }
      };
      reader.readAsText(file);
    };
    input.click();
  };

  const BotaoImportar = () => (
    <div style={{display:"flex",flexDirection:"column",alignItems:"flex-end",gap:6}}>
      <div onClick={importarJSON} style={{
        display:"flex",alignItems:"center",gap:6,padding:"8px 16px",
        border:"1px solid "+BORDER,borderRadius:3,cursor:"pointer",
        fontSize:12,color:GOLD_DARK,fontWeight:600,background:"#fff",
      }}>📂 Importar JSON</div>
      {msgImport&&(
        <div style={{
          fontSize:11,padding:"6px 12px",borderRadius:3,
          background:msgImport.tipo==="ok"?GOLD_PALE:"#FFF0F0",
          border:"1px solid "+(msgImport.tipo==="ok"?GOLD:"#E57373"),
          color:msgImport.tipo==="ok"?GOLD_DARK:"#C62828",
        }}>{msgImport.tipo==="ok"?"✓ ":""}{msgImport.texto}</div>
      )}
    </div>
  );

  if (lista.length === 0) return (
    <div style={{maxWidth:680,margin:"0 auto",padding:"20px 16px 40px"}}>
      <div style={{fontSize:9,letterSpacing:2,textTransform:"uppercase",color:PURPLE,fontWeight:700,marginBottom:4}}>Pacientes na Nuvem</div>
      <div style={{fontSize:11,color:"#9A8060",marginBottom:16}}>Todos os atendimentos salvos na nuvem (Google Drive) ficam aqui — é a fonte principal pra resgatar o prontuário de qualquer paciente.</div>
      <Card>
        <ArquivoDriveSection onCarregar={onCarregar}/>
      </Card>

      <div onClick={()=>setShowLocalAvancado(!showLocalAvancado)} style={{marginTop:20,display:"flex",alignItems:"center",gap:8,cursor:"pointer",padding:"8px 4px"}}>
        <span style={{fontSize:10,letterSpacing:1.5,textTransform:"uppercase",color:"#9A8060",fontWeight:700}}>Avançado — arquivos salvos só neste computador</span>
        <span style={{fontSize:11,color:"#9A8060"}}>{showLocalAvancado?"▲":"▼"}</span>
      </div>
      {showLocalAvancado && (
        <div style={{marginTop:10}}>
          <div style={{display:"flex",justifyContent:"flex-end",marginBottom:12}}>
            <BotaoImportar/>
          </div>
          <Card>
            <div style={{textAlign:"center",padding:"40px 0",color:"#9A8060"}}>
              <div style={{fontSize:32,marginBottom:12}}>📁</div>
              <div style={{fontSize:13,fontWeight:600,marginBottom:6}}>Nenhum registro local neste computador</div>
              <div style={{fontSize:11}}>Isso é normal — o Google Drive acima é o método recomendado.</div>
            </div>
          </Card>
        </div>
      )}
    </div>
  );

  return (
    <div style={{maxWidth:680,margin:"0 auto",padding:"20px 16px 40px"}}>

      <div style={{fontSize:9,letterSpacing:2,textTransform:"uppercase",color:PURPLE,fontWeight:700,marginBottom:4}}>Pacientes na Nuvem</div>
      <div style={{fontSize:11,color:"#9A8060",marginBottom:16}}>Todos os atendimentos salvos na nuvem (Google Drive) ficam aqui — é a fonte principal pra resgatar o prontuário de qualquer paciente.</div>
      <Card>
        <ArquivoDriveSection onCarregar={onCarregar}/>
      </Card>

      <div onClick={()=>setShowLocalAvancado(!showLocalAvancado)} style={{marginTop:24,marginBottom:showLocalAvancado?10:0,display:"flex",alignItems:"center",gap:8,cursor:"pointer",padding:"8px 4px"}}>
        <span style={{fontSize:10,letterSpacing:1.5,textTransform:"uppercase",color:"#9A8060",fontWeight:700}}>Avançado — arquivos salvos só neste computador</span>
        <span style={{fontSize:11,color:"#9A8060"}}>{showLocalAvancado?"▲":"▼"}</span>
      </div>
      {showLocalAvancado && (<>

      {/* Cabeçalho com importar */}
      <div style={{display:"flex",justifyContent:"flex-end",marginBottom:10}}>
        <BotaoImportar/>
      </div>

      {/* Estatísticas */}
      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10,marginBottom:16}}>
        {[
          ["Atendimentos",stats.total+" de "+lista.length],
          ["Ticket médio",fmt2(stats.valorMedio)],
          ["Volume total",fmt2(stats.valorTotal)],
          ["Com entrada",stats.comEntrada+" ("+Math.round(stats.comEntrada/Math.max(stats.total,1)*100)+"%)"],
        ].map(([l,v])=>(
          <div key={l} style={{background:"#fff",border:"1px solid "+BORDER,borderRadius:4,padding:"12px 14px"}}>
            <div style={{fontSize:8,letterSpacing:2,textTransform:"uppercase",color:GOLD_DARK,fontWeight:700,marginBottom:4}}>{l}</div>
            <div style={{fontSize:16,fontWeight:700,color:"#1C1410",fontFamily:"Georgia,serif"}}>{v}</div>
          </div>
        ))}
      </div>

      {/* Filtros */}
      <Card style={{marginBottom:14}}>
        <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:12}}>
          <SectionTitle>Filtros</SectionTitle>
          {temFiltro && <div onClick={limparFiltros} style={{fontSize:10,color:GOLD_DARK,cursor:"pointer",padding:"2px 8px",border:"1px solid "+GOLD,borderRadius:20}}>✕ Limpar</div>}
        </div>
        <div style={{display:"flex",flexDirection:"column",gap:10}}>
          <input
            style={{...{width:"100%",padding:"9px 12px",border:"1px solid "+BORDER,borderRadius:2,fontSize:13,outline:"none",fontFamily:"inherit"}}}
            placeholder="Buscar por nome, CPF ou telefone..."
            value={busca} onChange={e=>setBusca(e.target.value)}
          />
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10}}>
            <div>
              <div style={{fontSize:9,letterSpacing:2,textTransform:"uppercase",color:GOLD_DARK,fontWeight:600,marginBottom:4}}>Procedimento</div>
              <select style={{width:"100%",padding:"8px 10px",border:"1px solid "+BORDER,borderRadius:2,fontSize:12,outline:"none",fontFamily:"inherit",cursor:"pointer"}} value={filtroProcedimento} onChange={e=>setFiltroProcedimento(e.target.value)}>
                <option value="">Todos</option>
                {todosProcedimentos.map(p=><option key={p} value={p}>{p}</option>)}
              </select>
            </div>
            <div>
              <div style={{fontSize:9,letterSpacing:2,textTransform:"uppercase",color:GOLD_DARK,fontWeight:600,marginBottom:4}}>Forma de pagamento</div>
              <select style={{width:"100%",padding:"8px 10px",border:"1px solid "+BORDER,borderRadius:2,fontSize:12,outline:"none",fontFamily:"inherit",cursor:"pointer"}} value={filtroForma} onChange={e=>setFiltroForma(e.target.value)}>
                <option value="">Todas</option>
                {todasFormas.map(f=><option key={f} value={f}>{f}</option>)}
              </select>
            </div>
          </div>
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10}}>
            <div>
              <div style={{fontSize:9,letterSpacing:2,textTransform:"uppercase",color:GOLD_DARK,fontWeight:600,marginBottom:4}}>Data — de</div>
              <input type="date" style={{width:"100%",padding:"8px 10px",border:"1px solid "+BORDER,borderRadius:2,fontSize:12,outline:"none",fontFamily:"inherit"}} value={filtroData.de} onChange={e=>setFiltroData(p=>({...p,de:e.target.value}))}/>
            </div>
            <div>
              <div style={{fontSize:9,letterSpacing:2,textTransform:"uppercase",color:GOLD_DARK,fontWeight:600,marginBottom:4}}>Data — até</div>
              <input type="date" style={{width:"100%",padding:"8px 10px",border:"1px solid "+BORDER,borderRadius:2,fontSize:12,outline:"none",fontFamily:"inherit"}} value={filtroData.ate} onChange={e=>setFiltroData(p=>({...p,ate:e.target.value}))}/>
            </div>
          </div>
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10}}>
            <div>
              <div style={{fontSize:9,letterSpacing:2,textTransform:"uppercase",color:GOLD_DARK,fontWeight:600,marginBottom:4}}>Valor mínimo</div>
              <input type="number" style={{width:"100%",padding:"8px 10px",border:"1px solid "+BORDER,borderRadius:2,fontSize:12,outline:"none",fontFamily:"inherit"}} placeholder="R$ 0" value={filtroValor.min} onChange={e=>setFiltroValor(p=>({...p,min:e.target.value}))}/>
            </div>
            <div>
              <div style={{fontSize:9,letterSpacing:2,textTransform:"uppercase",color:GOLD_DARK,fontWeight:600,marginBottom:4}}>Valor máximo</div>
              <input type="number" style={{width:"100%",padding:"8px 10px",border:"1px solid "+BORDER,borderRadius:2,fontSize:12,outline:"none",fontFamily:"inherit"}} placeholder="R$ ∞" value={filtroValor.max} onChange={e=>setFiltroValor(p=>({...p,max:e.target.value}))}/>
            </div>
          </div>
        </div>
      </Card>

      {/* Lista */}
      {filtrados.length === 0 ? (
        <Card><div style={{textAlign:"center",padding:20,color:"#9A8060",fontSize:12}}>Nenhum resultado para os filtros aplicados.</div></Card>
      ) : (
        <div style={{display:"flex",flexDirection:"column",gap:8}}>
          {filtrados.map(r=>(
            <div key={r.id} style={{background:"#fff",border:"1px solid "+(expandido===r.id?GOLD:BORDER),borderRadius:4,overflow:"hidden"}}>
              <div onClick={()=>setExpandido(expandido===r.id?null:r.id)} style={{display:"flex",alignItems:"center",padding:"14px 16px",cursor:"pointer",borderLeft:"4px solid "+(expandido===r.id?GOLD:BORDER)}}>
                <div style={{flex:1}}>
                  <div style={{fontSize:13,fontWeight:700,color:"#1C1410"}}>{r.paciente}</div>
                  <div style={{fontSize:10,color:"#9A8060",marginTop:2}}>{dataFmt(r.dataConsulta)} · {r.responsavel?.split(" ").slice(0,3).join(" ")}</div>
                </div>
                <div style={{textAlign:"right",flexShrink:0}}>
                  <div style={{fontSize:13,fontWeight:700,color:GOLD_DARK}}>{fmt2(r.valorTotal)}</div>
                  <div style={{fontSize:10,color:"#9A8060",marginTop:2}}>{(r.procedimentos||[]).length} proc.</div>
                </div>
                <div style={{marginLeft:12,color:GOLD_DARK,fontSize:12}}>{expandido===r.id?"▲":"▼"}</div>
              </div>
              {expandido===r.id&&(
                <div style={{padding:"14px 16px",borderTop:"1px solid "+BORDER,background:CREAM}}>
                  <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:8,marginBottom:12}}>
                    {[["CPF",r.cpf||"—"],["Telefone",r.telefone||"—"],["Nascimento",dataFmt(r.dataNasc)],["Consulta",dataFmt(r.dataConsulta)]].map(([l,v])=>(
                      <div key={l} style={{padding:"8px 10px",background:"#fff",border:"1px solid "+BORDER,borderRadius:3}}>
                        <div style={{fontSize:8,letterSpacing:1.5,textTransform:"uppercase",color:GOLD_DARK,fontWeight:600,marginBottom:2}}>{l}</div>
                        <div style={{fontSize:11,color:"#1C1410"}}>{v}</div>
                      </div>
                    ))}
                  </div>
                  {(r.procedimentos||[]).length>0&&(
                    <div style={{marginBottom:10}}>
                      <div style={{fontSize:9,letterSpacing:2,textTransform:"uppercase",color:GOLD_DARK,fontWeight:600,marginBottom:6}}>Procedimentos</div>
                      <div style={{display:"flex",flexWrap:"wrap",gap:4}}>
                        {r.procedimentos.map((p,i)=><span key={i} style={{fontSize:10,padding:"3px 10px",background:GOLD_PALE,border:"1px solid "+GOLD_LIGHT,borderRadius:20,color:GOLD_DARK}}>{p}</span>)}
                      </div>
                    </div>
                  )}
                  {(r.formas||[]).length>0&&(
                    <div style={{marginBottom:10}}>
                      <div style={{fontSize:9,letterSpacing:2,textTransform:"uppercase",color:GOLD_DARK,fontWeight:600,marginBottom:6}}>Pagamento</div>
                      <div style={{fontSize:11,color:"#5C4A2A"}}>{r.formas.join(" · ")}{r.temEntrada?" · com entrada":""}</div>
                    </div>
                  )}
                  <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginTop:8}}>
                    <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
                      {onCarregar&&r._p1&&(
                        <div onClick={()=>onCarregar(r)} style={{fontSize:11,color:GOLD_DARK,cursor:"pointer",padding:"5px 12px",border:"1px solid "+GOLD,borderRadius:2,fontWeight:600}}>
                          ✎ Abrir para edição
                        </div>
                      )}
                      <div onClick={()=>{
                        try {
                          const json = JSON.stringify(r, null, 2);
                          const nome = "integra_"+((r.paciente||"atendimento").replace(/[^a-zA-Z0-9]/g,"_"))+"_"+new Date(r.data||Date.now()).toLocaleDateString("pt-BR").replace(/\//g,"-")+".json";
                          const bytes = new TextEncoder().encode(json);
                          const blob = new Blob([bytes], {type:"application/octet-stream"});
                          const url = URL.createObjectURL(blob);
                          const a = document.createElement("a");
                          a.href = url;
                          a.download = nome;
                          a.style.display = "none";
                          document.body.appendChild(a);
                          a.click();
                          setTimeout(()=>{ document.body.removeChild(a); URL.revokeObjectURL(url); }, 1000);
                        } catch(e) { alert("Erro ao exportar: " + e.message); }
                      }} style={{fontSize:11,color:"#5C4A2A",cursor:"pointer",padding:"5px 12px",border:"1px solid "+BORDER,borderRadius:2,fontWeight:600}}>
                        ⬇ Baixar JSON
                      </div>
                    </div>
                    {confirmExcluir===r.id?(
                      <div style={{display:"flex",gap:8,alignItems:"center"}}>
                        <span style={{fontSize:11,color:"#9A8060"}}>Confirmar exclusão?</span>
                        <div onClick={()=>{excluirRelatorio(r.id);setLista(carregarRelatorios());setConfirmExcluir(null);setExpandido(null);}} style={{fontSize:11,padding:"4px 10px",background:"#9A8060",color:"#fff",borderRadius:2,cursor:"pointer"}}>Excluir</div>
                        <div onClick={()=>setConfirmExcluir(null)} style={{fontSize:11,padding:"4px 10px",border:"1px solid "+BORDER,borderRadius:2,cursor:"pointer",color:"#5C4A2A"}}>Cancelar</div>
                      </div>
                    ):(
                      <div onClick={()=>setConfirmExcluir(r.id)} style={{fontSize:10,color:"#9A8060",cursor:"pointer",padding:"3px 8px",border:"1px solid "+BORDER,borderRadius:2}}>✕ Excluir</div>
                    )}
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      </>)}

    </div>
  );
}

// ─── APP PRINCIPAL ────────────────────────────────
const p1Initial = {
  nome:"",
  cpf:"",
  telefone:"",
  email:"",
  dataNasc:"",
  idade:"",
  isMinor:false,
  respNome:"",
  respCpf:"",
  dataConsulta:new Date().toISOString().split("T")[0],
  responsavel:"Dr. Arthur A. Cheade",
  assinatura:"",
  anamnese:null,
  anamneseEspecialidade:"",
};
const ACHADOS_DEFAULT = [
  {id:"gengivite",      label:"Gengivite",          cor:"#E57373"},
  {id:"carie_ativa",    label:"Cárie ativa",         cor:"#8D6E63"},
  {id:"suspeita_carie", label:"Suspeita de cárie",   cor:"#FFB74D"},
  {id:"perda_ossea",    label:"Perda óssea",         cor:"#7986CB"},
  {id:"retracao",       label:"Retração gengival",   cor:"#F06292"},
  {id:"desgaste",       label:"Desgaste dentário",   cor:"#4DB6AC"},
  {id:"erosao",         label:"Erosão dentária",     cor:"#81C784"},
  {id:"fratura",        label:"Fratura dentária",    cor:"#FF8A65"},
  {id:"ausente",        label:"Dentes ausentes",     cor:"#90A4AE"},
];
function getAchadosInicial() {
  try {
    const saved = localStorage.getItem("integra_achados_config");
    return saved ? JSON.parse(saved) : ACHADOS_DEFAULT;
  } catch(e) { return ACHADOS_DEFAULT; }
}
const p2Initial = {achadosDente:{},achadoAtivo:null,segAtivo:null,arcadaAtiva:null,obsTexto:"",obsCorrigido:"",achados:null,obsAchados:{},notasInternas:"",faltouConsulta:false};



// Procedimentos pré-definidos
const PROC_BASE = [
  {
    id: "profilaxia",
    nome: "Profilaxia",
    icone: "✦",
    descricao: "Limpeza e polimento dental",
    modo: "regiao",
    valorPadrao: 250,
  },
  {
    id: "clareamento",
    nome: "Clareamento Dental",
    icone: "✦",
    descricao: "Clareamento de consultório",
    modo: "regiao",
    valorPadrao: 800,
  },
  {
    id: "restauracao",
    nome: "Restauração",
    icone: "✦",
    descricao: "Restauração em resina composta",
    modo: "dente",
    valorPadrao: 320,
  },
  {
    id: "extracao",
    nome: "Extração Dentária",
    icone: "✦",
    descricao: "Extração simples",
    modo: "dente",
    valorPadrao: 280,
  },
  {
    id: "endodontia",
    nome: "Endodontia",
    icone: "✦",
    descricao: "Tratamento de canal",
    modo: "dente",
    valorPadrao: 900,
  },
  {
    id: "implante",
    nome: "Implante Dentário",
    icone: "✦",
    descricao: "Implante de titânio",
    modo: "dente",
    valorPadrao: 2800,
  },
  {
    id: "protese",
    nome: "Prótese Dentária",
    icone: "✦",
    descricao: "Prótese sobre implante ou convencional",
    modo: "dente",
    valorPadrao: 1800,
  },
  {
    id: "dtm",
    nome: "DTM",
    icone: "✦",
    descricao: "Disfunção temporomandibular",
    modo: "livre",
    valorPadrao: 1200,
  },
  {
    id: "ortodontia",
    nome: "Ortodontia",
    icone: "✦",
    descricao: "Aparelho ortodôntico (instalação)",
    modo: "regiao",
    valorPadrao: 3500,
  },
];



const TODOS = Object.values(QUADRANTES).flat();
const SUP = [...QUADRANTES.q1, ...QUADRANTES.q2];
const INF = [...QUADRANTES.q3, ...QUADRANTES.q4];

const parseMoeda = v => parseFloat(String(v).replace(/[^0-9,]/g, "").replace(",", ".")) || 0;

function MiniDente({ numero, selecionado, onClick }) {
  const tipo = tipoDente(numero);
  const size = tipo === "molar" ? 24 : tipo === "premolar" ? 21 : 19;
  return (
    <div onClick={() => onClick(numero)} style={{
      display: "flex", flexDirection: "column", alignItems: "center", gap: 2, cursor: "pointer",
    }}>
      <div style={{
        width: size, height: size,
        borderRadius: tipo === "anterior" ? "50%" : 3,
        border: "2px solid " + (selecionado ? GOLD_DARK : BORDER),
        background: selecionado ? GOLD : "#fff",
        display: "flex", alignItems: "center", justifyContent: "center",
        transition: "all 0.1s",
      }}>
        {selecionado && <span style={{ fontSize: 8, color: "#fff", fontWeight: 900 }}>✓</span>}
      </div>
      <span style={{ fontSize: 7, color: selecionado ? GOLD_DARK : "#C0B090", fontWeight: selecionado ? 700 : 400 }}>{numero}</span>
    </div>
  );
}

function OdontogramaMini({ selecionados, onToggle }) {
  return (
    <div style={{ background: CREAM, borderRadius: 3, padding: "10px 6px", border: "1px solid " + BORDER }}>
      <div style={{ textAlign: "center", fontSize: 8, letterSpacing: 1.5, color: "#C0B090", textTransform: "uppercase", marginBottom: 5 }}>Superior</div>
      <div style={{ display: "flex", justifyContent: "center", gap: 2, marginBottom: 5 }}>
        <div style={{ display: "flex", gap: 2, paddingRight: 5, borderRight: "1px dashed " + BORDER }}>
          {QUADRANTES.q1.map(n => <MiniDente key={n} numero={n} selecionado={selecionados.includes(n)} onClick={onToggle} />)}
        </div>
        <div style={{ display: "flex", gap: 2, paddingLeft: 5 }}>
          {QUADRANTES.q2.map(n => <MiniDente key={n} numero={n} selecionado={selecionados.includes(n)} onClick={onToggle} />)}
        </div>
      </div>
      <div style={{ borderTop: "1px dashed " + BORDER, margin: "3px 0" }} />
      <div style={{ display: "flex", justifyContent: "center", gap: 2, marginTop: 5 }}>
        <div style={{ display: "flex", gap: 2, paddingRight: 5, borderRight: "1px dashed " + BORDER }}>
          {[...QUADRANTES.q4].reverse().map(n => <MiniDente key={n} numero={n} selecionado={selecionados.includes(n)} onClick={onToggle} />)}
        </div>
        <div style={{ display: "flex", gap: 2, paddingLeft: 5 }}>
          {[...QUADRANTES.q3].reverse().map(n => <MiniDente key={n} numero={n} selecionado={selecionados.includes(n)} onClick={onToggle} />)}
        </div>
      </div>
      <div style={{ textAlign: "center", fontSize: 8, letterSpacing: 1.5, color: "#C0B090", textTransform: "uppercase", marginTop: 5 }}>Inferior</div>

      {/* Decíduos */}
      <div style={{ borderTop: "1px dashed " + BORDER, marginTop: 6, paddingTop: 6 }}>
        <div style={{ textAlign: "center", fontSize: 7, letterSpacing: 1.5, color: "#C0B090", textTransform: "uppercase", marginBottom: 4, opacity: 0.7 }}>Decíduos</div>
        <div style={{ display: "flex", justifyContent: "center", gap: 2, marginBottom: 3 }}>
          <div style={{ display: "flex", gap: 2, paddingRight: 4, borderRight: "1px dashed " + BORDER }}>
            {DECIDUOS.d1.map(n => <MiniDente key={n} numero={n} selecionado={selecionados.includes(n)} onClick={onToggle} />)}
          </div>
          <div style={{ display: "flex", gap: 2, paddingLeft: 4 }}>
            {DECIDUOS.d2.map(n => <MiniDente key={n} numero={n} selecionado={selecionados.includes(n)} onClick={onToggle} />)}
          </div>
        </div>
        <div style={{ borderTop: "1px dashed " + BORDER, margin: "2px 0" }} />
        <div style={{ display: "flex", justifyContent: "center", gap: 2, marginTop: 3 }}>
          <div style={{ display: "flex", gap: 2, paddingRight: 4, borderRight: "1px dashed " + BORDER }}>
            {[...DECIDUOS.d3].reverse().map(n => <MiniDente key={n} numero={n} selecionado={selecionados.includes(n)} onClick={onToggle} />)}
          </div>
          <div style={{ display: "flex", gap: 2, paddingLeft: 4 }}>
            {[...DECIDUOS.d4].reverse().map(n => <MiniDente key={n} numero={n} selecionado={selecionados.includes(n)} onClick={onToggle} />)}
          </div>
        </div>
      </div>
    </div>
  );
}

function ProcedimentoItem({ proc, item, onChange, onRemove, editavel=false }) {
  const [expandido, setExpandido] = useState(false);
  const [valorPorDente, setValorPorDente] = useState(false);
  const [showAnotacao, setShowAnotacao] = useState(false);

  // Migração única: Observação (campo removido) vira o primeiro item de Etapas/Detalhes
  useEffect(()=>{
    if(item.obs && item.obs.trim()) {
      onChange({...item, subtopicos:[item.obs.trim(), ...(item.subtopicos||[])], obs:""});
    }
  },[]);

  // Subtotal: se valorPorDente, soma valores individuais; senão, unitário × qtd
  const modoEfetivo = item.modo || proc.modo;
  const subtotal = modoEfetivo === "dente"
    ? valorPorDente && item.valoresDente
      ? item.dentes?.reduce((acc, n) => acc + parseMoeda(item.valoresDente[n] || item.valor), 0) || 0
      : (item.dentes?.length || 0) * parseMoeda(item.valor)
    : proc.subtipos
      ? Object.values(item.subtipos || {}).reduce((acc, st) => acc + parseMoeda(st.valor || "0"), 0)
      : parseMoeda(item.valor) * (item.qtd || 1);

  const toggleDente = (n) => {
    const atual = item.dentes || [];
    const novo = atual.includes(n) ? atual.filter(x => x !== n) : [...atual, n];
    onChange({ ...item, dentes: novo });
  };

  const toggleRegiao = (regiao) => {
    let dentes = [];
    if (regiao === "boca") dentes = TODOS;
    else if (regiao === "sup") dentes = SUP;
    else if (regiao === "inf") dentes = INF;
    onChange({ ...item, regiao, dentes });
  };

  const descricaoDentes = () => {
    if (!item.dentes || item.dentes.length === 0) return "Nenhum dente selecionado";
    if (item.dentes.length === TODOS.length) return "Boca toda";
    if (item.dentes.length === SUP.length && SUP.every(d => item.dentes.includes(d))) return "Arcada superior";
    if (item.dentes.length === INF.length && INF.every(d => item.dentes.includes(d))) return "Arcada inferior";
    return item.dentes.sort((a, b) => a - b).join(", ");
  };

  return (
    <div style={{
      border: "1px solid " + (item.ativo ? GOLD : BORDER),
      borderRadius: 4, overflow: "hidden",
      background: item.ativo ? "#fff" : "#FAFAF8",
    }}>
      {item._showMiniOrc && (
        <MiniOrcamento
          valor={subtotal}
          procNome={proc.nome}
          propostaInicial={item.proposta}
          onSave={(prop)=>{
            const novoValor = parseMoeda(prop.vb) > 0 ? prop.vb : item.valor;
            onChange({...item, valor: novoValor, proposta:prop, _showMiniOrc:false});
          }}
          onClose={()=>onChange({...item,_showMiniOrc:false})}
        />
      )}
      {/* Header do procedimento */}
      <div style={{
        display: "flex", alignItems: "center", gap: 0,
        borderLeft: "4px solid " + (item.ativo ? GOLD : BORDER),
      }}>
        {/* Toggle ativo */}
        <div onClick={() => onChange({ ...item, ativo: !item.ativo })} style={{
          width: 44, display: "flex", alignItems: "center", justifyContent: "center",
          alignSelf: "stretch", cursor: "pointer", flexShrink: 0,
          background: item.ativo ? GOLD_PALE : "transparent",
        }}>
          <div style={{
            width: 20, height: 20, borderRadius: "50%",
            border: "2px solid " + (item.ativo ? GOLD_DARK : BORDER),
            background: item.ativo ? GOLD : "#fff",
            display: "flex", alignItems: "center", justifyContent: "center",
          }}>
            {item.ativo && <span style={{ fontSize: 10, color: "#fff", fontWeight: 900 }}>✓</span>}
          </div>
        </div>

        {/* Info */}
        <div style={{ flex: 1, padding: "12px 8px 12px 4px" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <div style={{flex:1}}>
              <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between" }}>
                <div style={{ fontSize: 13, fontWeight: 700, color: item.ativo ? "#1C1410" : "#9A8060" }}>
                  {editavel ? (
                    <input
                      value={item.nome!=null?item.nome:proc.nome}
                      onChange={e=>{e.stopPropagation();onChange({...item, nome:e.target.value});}}
                      onClick={e=>e.stopPropagation()}
                      spellCheck={false}
                      style={{fontFamily:"inherit",fontSize:13,fontWeight:700,color:"inherit",border:"none",borderBottom:"1px dashed "+BORDER,background:"transparent",outline:"none",width:"100%",padding:"2px 0"}}
                    />
                  ) : proc.nome}
                </div>
                {item.ativo && (<>
                  <div style={{display:"flex",alignItems:"center",gap:4}}>
                    <div onClick={e=>{e.stopPropagation();onChange({...item,_showMiniOrc:!item._showMiniOrc});}} style={{fontSize:10,color:item.proposta?"#fff":PURPLE,cursor:"pointer",padding:"4px 12px",border:"1.5px solid "+(item.proposta?PURPLE:PURPLE_LIGHT),borderRadius:20,whiteSpace:"nowrap",background:item.proposta?PURPLE:"#F3EDF6",fontWeight:600}}>
                      {item.proposta?"✓ Configurado":"Formas de pagamento"}
                    </div>
                  </div>
                  {/* Resumo das condições de pagamento da proposta individual */}
                  {item.proposta&&item.proposta.fc&&item.proposta.fc.length>0&&(
                    <div style={{display:"flex",flexWrap:"wrap",gap:4,marginTop:6}}>
                      {(()=>{
                        const prop=item.proposta;
                        const vb2=parseFloat(String(prop.vb||0).replace(",","."))||0;
                        const dp2=prop.ds===-1?(parseFloat(prop.dc)||0):(prop.ds||0);
                        const vf2=dp2>0?vb2*(1-dp2/100):vb2;
                        const entVal=prop.entrada?((prop.entradaTipo||"pct")==="pct"?vb2*(parseFloat(prop.entradaVal||0)/100):parseFloat(prop.entradaVal||0)):0;
                        const saldo=prop.entrada?Math.max(0,vb2-entVal):vf2;
                        const tags=[];
                        if(prop.entrada&&entVal>0) tags.push({lb:"Entrada "+fmt(entVal),cor:"#E8F5E9",txt:"#2E7D32"});
                        if(prop.fc.includes("pix")||prop.fc.includes("dinheiro")){
                          const ms=[prop.fc.includes("pix")&&"PIX",prop.fc.includes("dinheiro")&&"Dinh."].filter(Boolean).join("/");
                          tags.push({lb:ms+" "+fmt(dp2>0?vf2:saldo),cor:GOLD_PALE,txt:GOLD_DARK});
                        }
                        if(prop.fc.includes("credito")){
                          const mx=prop.cp?parseInt(prop.cp):12;
                          tags.push({lb:"Cartão até "+mx+"x",cor:"#F3EDF6",txt:PURPLE});
                        }
                        if(prop.fc.includes("boleto")){
                          const bp=parseInt(prop.bp||"6");
                          tags.push({lb:"Boleto "+bp+"x",cor:"#FFF8E1",txt:"#E65100"});
                        }
                        return tags.map((t,i)=>(
                          <span key={i} style={{fontSize:8,padding:"2px 7px",borderRadius:10,background:t.cor,color:t.txt,fontWeight:600,whiteSpace:"nowrap"}}>{t.lb}</span>
                        ));
                      })()}
                    </div>
                  )}
                </>)}
              </div>
              {item.ativo && !expandido && (
                <div style={{ marginTop: 4 }}>
                  {proc.subtipos
                    ? <span style={{fontSize:10,color:"#9A8060"}}>{Object.keys(item.subtipos || {}).map(id => proc.subtipos.find(s=>s.id===id)?.label).filter(Boolean).join(" + ") || "Selecione o tipo"}</span>
                    : modoEfetivo === "dente"
                    ? <span style={{fontSize:10,color:"#9A8060"}}>{descricaoDentes()}</span>
                    : modoEfetivo === "regiao"
                    ? <div style={{display:"flex",gap:5,flexWrap:"wrap",marginTop:2}}>
                        {[["boca","Boca toda"],["sup","Sup."],["inf","Inf."]].map(([k,l])=>(
                          <div key={k} onClick={e=>{e.stopPropagation();onChange({...item,regiao:k});}} style={{padding:"2px 8px",borderRadius:20,fontSize:10,cursor:"pointer",border:"1.5px solid "+(item.regiao===k?GOLD_DARK:BORDER),background:item.regiao===k?GOLD_PALE:"#fff",color:item.regiao===k?GOLD_DARK:"#5C4A2A",fontWeight:item.regiao===k?700:400}}>{l}</div>
                        ))}
                      </div>
                    : null}
                </div>
              )}
            </div>
            {item.ativo && !expandido && (
              <div style={{ textAlign: "right", flexShrink: 0 }}>
                <div style={{ fontSize: 13, fontWeight: 700, color: GOLD_DARK }}>{fmt(subtotal)}</div>
                {modoEfetivo === "dente" && item.dentes?.length > 1 && (
                  <div style={{ fontSize: 9, color: "#9A8060" }}>{item.dentes.length}x {fmt(parseMoeda(item.valor))}</div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Expandir */}
        {item.ativo && (
          <div onClick={() => setExpandido(!expandido)} style={{
            width: 40, alignSelf: "stretch", display: "flex", alignItems: "center",
            justifyContent: "center", cursor: "pointer", borderLeft: "1px solid " + BORDER,
            color: GOLD_DARK, fontSize: 14, flexShrink: 0,
          }}>
            {expandido ? "▲" : "▼"}
          </div>
        )}
      </div>

      {/* Painel expandido */}
      {item.ativo && expandido && (
        <div style={{ padding: "14px 16px", borderTop: "1px solid " + BORDER, background: CREAM }}>

          {/* Subtipos multi-select (ex: DTM) */}
          {proc.subtipos && (
            <div style={{ marginBottom: 14 }}>
              <div style={{ fontSize: 9, letterSpacing: 2, textTransform: "uppercase", color: GOLD_DARK, fontWeight: 700, marginBottom: 8 }}>Tipo de tratamento</div>
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {proc.subtipos.map(st => {
                  const subtiposAtivos = item.subtipos || {};
                  const ativo = !!subtiposAtivos[st.id];
                  const toggleSt = () => {
                    const novo = { ...subtiposAtivos };
                    if (ativo) {
                      delete novo[st.id];
                    } else {
                      novo[st.id] = { valor: String(st.valorPadrao).replace(".", ",") };
                    }
                    onChange({ ...item, subtipos: novo });
                  };
                  return (
                    <div key={st.id}>
                      <div onClick={toggleSt} style={{
                        display: "flex", alignItems: "center", gap: 10, padding: "9px 12px",
                        borderRadius: 3, cursor: "pointer",
                        border: "1.5px solid " + (ativo ? GOLD_DARK : BORDER),
                        background: ativo ? GOLD_PALE : "#fff",
                      }}>
                        <div style={{
                          width: 18, height: 18, borderRadius: 3, flexShrink: 0,
                          border: "2px solid " + (ativo ? GOLD_DARK : BORDER),
                          background: ativo ? GOLD : "#fff",
                          display: "flex", alignItems: "center", justifyContent: "center",
                        }}>
                          {ativo && <span style={{ fontSize: 9, color: "#fff", fontWeight: 900 }}>✓</span>}
                        </div>
                        <span style={{ fontSize: 12, fontWeight: ativo ? 700 : 400, color: ativo ? GOLD_DARK : "#1C1410", flex: 1 }}>{st.label}</span>
                        {ativo && <span style={{ fontSize: 12, fontWeight: 600, color: GOLD_DARK }}>{fmt(parseMoeda(subtiposAtivos[st.id]?.valor || "0"))}</span>}
                      </div>
                      {ativo && (
                        <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 12px", background: "#FDFAF4", border: "1px solid " + BORDER, borderTop: "none", borderRadius: "0 0 3px 3px" }}>
                          <span style={{ fontSize: 11, color: GOLD_DARK }}>R$</span>
                          <input
                            style={{ width: 110, padding: "6px 8px", border: "1px solid " + BORDER, borderRadius: 2, fontSize: 13, fontWeight: 600, color: GOLD_DARK, background: "#fff", outline: "none", fontFamily: "inherit" }}
                            value={subtiposAtivos[st.id]?.valor || ""}
                            onChange={e => {
                              const novo = { ...subtiposAtivos, [st.id]: { valor: e.target.value.replace(/[^0-9,]/g, "") } };
                              onChange({ ...item, subtipos: novo });
                            }}
                            placeholder="0,00"
                          />
                          <span style={{ fontSize: 10, color: "#9A8060" }}>por sessão/tratamento</span>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Tipo do procedimento — editável para procedimentos personalizados */}
          {editavel && (
            <div style={{ marginBottom: 14 }}>
              <div style={{ fontSize: 9, letterSpacing: 2, textTransform: "uppercase", color: GOLD_DARK, fontWeight: 700, marginBottom: 6 }}>Tipo</div>
              <div style={{ display: "flex", gap: 6 }}>
                {[["dente","Por dente"],["regiao","Por região"],["livre","Valor livre"]].map(([k,l])=>(
                  <div key={k} onClick={()=>onChange({...item, modo:k, dentes:[], regiao:k==="regiao"?"boca":null})}
                    style={{flex:1,padding:"7px 10px",borderRadius:3,cursor:"pointer",textAlign:"center",
                      border:"1.5px solid "+(modoEfetivo===k?GOLD_DARK:BORDER),
                      background:modoEfetivo===k?GOLD_PALE:"#fff",
                      color:modoEfetivo===k?GOLD_DARK:"#5C4A2A",
                      fontSize:11,fontWeight:modoEfetivo===k?700:400}}>
                    {l}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Valor — com opção de valor por dente individual */}
          {!proc.subtipos && <div style={{ marginBottom: 14 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 6 }}>
              <div style={{ fontSize: 9, letterSpacing: 2, textTransform: "uppercase", color: GOLD_DARK, fontWeight: 700 }}>
                Valor {modoEfetivo === "dente" ? (valorPorDente ? "individual por dente" : "por dente (único)") : ""}
              </div>
              {modoEfetivo === "dente" && item.dentes?.length > 0 && (
                <div onClick={() => setValorPorDente(!valorPorDente)} style={{ fontSize: 10, color: valorPorDente ? GOLD_DARK : "#9A8060", cursor: "pointer", padding: "2px 8px", border: "1px solid " + (valorPorDente ? GOLD : BORDER), borderRadius: 20 }}>
                  {valorPorDente ? "✓ Individual" : "Definir por dente"}
                </div>
              )}
            </div>
            {!valorPorDente ? (
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span style={{ fontSize: 13, color: GOLD_DARK, fontWeight: 600 }}>R$</span>
                <input
                  style={{ width: 120, padding: "8px 10px", border: "1px solid " + BORDER, borderRadius: 2, fontSize: 14, fontWeight: 600, color: GOLD_DARK, background: "#fff", outline: "none", fontFamily: "inherit" }}
                  value={item.valor}
                  onChange={e => onChange({ ...item, valor: e.target.value.replace(/[^0-9,]/g, "") })}
                  placeholder="0,00"
                />
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {(item.dentes || []).sort((a, b) => a - b).map(n => (
                  <div key={n} style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <div style={{ fontSize: 10, color: "#5C4A2A", minWidth: 140 }}>{nomeDente(n)}</div>
                    <span style={{ fontSize: 12, color: GOLD_DARK, fontWeight: 600 }}>R$</span>
                    <input
                      style={{ width: 100, padding: "6px 8px", border: "1px solid " + BORDER, borderRadius: 2, fontSize: 13, fontWeight: 600, color: GOLD_DARK, background: "#fff", outline: "none", fontFamily: "inherit" }}
                      value={(item.valoresDente||{})[n]!==undefined?(item.valoresDente||{})[n]:item.valor}
                      onChange={e => onChange({ ...item, valoresDente: { ...(item.valoresDente || {}), [n]: e.target.value.replace(/[^0-9,]/g, "") } })}
                      placeholder="0,00"
                    />
                  </div>
                ))}
              </div>
            )}
          </div>}

          {/* Seleção por região */}
          {modoEfetivo === "regiao" && modoEfetivo !== "livre" && (
            <div>
              <div style={{ fontSize: 9, letterSpacing: 2, textTransform: "uppercase", color: GOLD_DARK, fontWeight: 700, marginBottom: 8 }}>Região</div>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {[["boca", "Boca toda"], ["sup", "Arcada superior"], ["inf", "Arcada inferior"], [null, "Nenhuma"]].map(([k, l]) => (
                  <div key={String(k)} onClick={() => k ? toggleRegiao(k) : onChange({...item, regiao:null, dentes:[]})} style={{
                    padding: "6px 14px", borderRadius: 20, fontSize: 11, cursor: "pointer",
                    border: "1.5px solid " + (item.regiao === k ? GOLD_DARK : BORDER),
                    background: item.regiao === k ? GOLD_PALE : "#fff",
                    color: item.regiao === k ? GOLD_DARK : "#5C4A2A",
                    fontWeight: item.regiao === k ? 700 : 400,
                  }}>{l}</div>
                ))}
              </div>
            </div>
          )}

          {/* Seleção por dente */}
          {modoEfetivo === "dente" && modoEfetivo !== "livre" && (
            <div>
              <div style={{ fontSize: 9, letterSpacing: 2, textTransform: "uppercase", color: GOLD_DARK, fontWeight: 700, marginBottom: 8 }}>
                Selecione os dentes ({item.dentes?.length || 0} selecionado{item.dentes?.length !== 1 ? "s" : ""})
              </div>
              <OdontogramaMini selecionados={item.dentes || []} onToggle={toggleDente} />
              {item.dentes?.length > 0 && (
                <div onClick={() => onChange({ ...item, dentes: [] })} style={{
                  marginTop: 8, fontSize: 10, color: "#E57373", cursor: "pointer", textAlign: "right",
                }}>✕ Limpar seleção</div>
              )}
            </div>
          )}
          <div style={{ marginTop: 8 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 6 }}>
              <div style={{ fontSize: 9, letterSpacing: 2, textTransform: "uppercase", color: GOLD_DARK, fontWeight: 700 }}>Etapas / Detalhes</div>
              <div
                onClick={() => onChange({ ...item, subtopicos: [...(item.subtopicos || []), ""] })}
                style={{ fontSize: 12, color: GOLD_DARK, cursor: "pointer", padding: "8px 14px", border: "1.5px solid " + GOLD, borderRadius: 20, fontWeight: 700, background: GOLD_PALE }}
              >+ Adicionar</div>
            </div>
            {(item.subtopicos || []).length === 0 && (
              <div style={{ fontSize: 11, color: "#9A8060", fontStyle: "italic", padding: "4px 0" }}>
                Nenhuma etapa adicionada — clique em "+ Adicionar" para criar subtópicos
              </div>
            )}
            {(item.subtopicos || []).map((st, si) => (
              <div key={si} style={{ display: "flex", gap: 6, alignItems: "center", marginBottom: 8 }}>
                <div style={{ fontSize: 11, color: GOLD_DARK, fontWeight: 700, minWidth: 18 }}>{si + 1}.</div>
                <textarea
                  spellCheck="true"
                  lang="pt-BR"
                  autoCorrect="on"
                  autoCapitalize="sentences"
                  rows={1}
                  style={{ flex: 1, padding: "10px 10px", border: "1px solid " + BORDER, borderRadius: 4, fontSize: 13, color: "#1C1410", background: "#fff", fontFamily: "inherit", resize: "none", lineHeight: 1.4, overflow: "hidden" }}
                  value={st}
                  onChange={e => {
                    e.target.style.height = "auto";
                    e.target.style.height = e.target.scrollHeight + "px";
                    const novos = [...(item.subtopicos || [])];
                    novos[si] = e.target.value;
                    onChange({ ...item, subtopicos: novos });
                  }}
                  placeholder={"Etapa " + (si + 1) + "..."}
                />
                <div
                  onClick={() => {
                    const novos = (item.subtopicos || []).filter((_, i) => i !== si);
                    onChange({ ...item, subtopicos: novos });
                  }}
                  style={{ fontSize: 14, color: "#9A8060", cursor: "pointer", padding: "10px 10px", flexShrink: 0 }}
                >✕</div>
              </div>
            ))}
          </div>

          {/* Anotação interna — recolhida, não aparece no relatório */}
          <div style={{ marginTop: 10, paddingTop: 10, borderTop: "1px dashed " + BORDER }}>
            <div onClick={()=>setShowAnotacao(!showAnotacao)} style={{fontSize:11,color:"#9A8060",display:"flex",alignItems:"center",gap:8,cursor:"pointer",padding:"8px 4px"}}>
              <span style={{fontWeight:600}}>📝 Anotação interna{item.anotacao?" ✓":""}</span>
              <span style={{fontSize:9,color:"#bbb",fontWeight:400}}>(não aparece no relatório)</span>
              <span style={{marginLeft:"auto",fontSize:10}}>{showAnotacao?"▲":"▼"}</span>
            </div>
            {showAnotacao && (
              <input
                value={item.anotacao || ""}
                onChange={e => onChange({ ...item, anotacao: e.target.value })}
                placeholder="Ex: Orçamento premium, pacote completo..."
                style={{width:"100%",marginTop:6,padding:"11px 10px",border:"1px dashed #ccc",borderRadius:4,fontSize:14,fontFamily:"inherit",color:"#9A8060",background:"#FAFAF8",outline:"none",boxSizing:"border-box"}}
              />
            )}
          </div>
        </div>
      )}

    </div>
  );
}

function ModalConfirmarExclusao({qtd, onConfirmar, onCancelar}) {
  const [texto, setTexto] = React.useState("");
  const ok = texto.trim().toUpperCase()==="EXCLUIR";
  return (
    <div style={{position:"fixed",top:0,left:0,right:0,bottom:0,background:"rgba(0,0,0,0.5)",zIndex:800,display:"flex",alignItems:"center",justifyContent:"center",padding:16}}>
      <div style={{background:"#fff",borderRadius:8,padding:24,maxWidth:360,width:"100%"}}>
        <div style={{fontSize:14,fontWeight:700,color:"#C62828",marginBottom:8}}>Excluir {qtd>1?qtd+" arquivos":"arquivo"} do Drive?</div>
        <div style={{fontSize:12,color:"#5C4A2A",marginBottom:14,lineHeight:1.6}}>Essa ação não pode ser desfeita. Digite <b>EXCLUIR</b> abaixo para confirmar.</div>
        <input value={texto} onChange={e=>setTexto(e.target.value)} placeholder="EXCLUIR" style={{width:"100%",padding:"11px 12px",border:"1px solid "+BORDER,borderRadius:4,fontSize:14,fontFamily:"inherit",boxSizing:"border-box",marginBottom:14}}/>
        <div style={{display:"flex",gap:8}}>
          <div onClick={onCancelar} style={{flex:1,padding:"11px",textAlign:"center",border:"1px solid "+BORDER,borderRadius:4,cursor:"pointer",fontSize:12,color:"#9A8060"}}>Cancelar</div>
          <div onClick={()=>{if(ok)onConfirmar();}} style={{flex:1,padding:"11px",textAlign:"center",background:ok?"#C62828":"#eee",color:ok?"#fff":"#bbb",borderRadius:4,cursor:ok?"pointer":"default",fontSize:12,fontWeight:700}}>Excluir</div>
        </div>
      </div>
    </div>
  );
}

// Backup completo (todos os pacientes do Drive + histórico do Prontuário), baixado como um arquivo único.
async function executarBackupCompleto(setBaixandoBackup) {
  try {
    setBaixandoBackup("Preparando...");
    const lista = await gdriveListarTodos();
    const pacientes = [];
    for(let i=0;i<lista.length;i+=5) {
      setBaixandoBackup("Baixando "+Math.min(i+5,lista.length)+" de "+lista.length+"...");
      const lote = await Promise.all(lista.slice(i,i+5).map(async a=>{
        try { return {arquivo:a.name, id:a.id, conteudo:await gdriveCarregarArquivo(a.id)}; }
        catch(e) { return {arquivo:a.name, id:a.id, erro:e.message}; }
      }));
      pacientes.push(...lote);
    }
    let prontuarioVisitas = null;
    try {
      prontuarioVisitas = await new Promise((res,rej)=>onFirebaseReady(()=>{ _fbDb.ref(PRONTUARIO_FB_PATH).once("value").then(sn=>res(sn.val())).catch(rej); }));
    } catch(e) { console.error("Backup: prontuário não incluído:", e); }
    const pacote = {exportadoEm:new Date().toISOString(), totalPacientes:pacientes.length, pacientes, prontuarioVisitas};
    const url = URL.createObjectURL(new Blob([JSON.stringify(pacote)],{type:"application/json"}));
    const a = document.createElement("a");
    a.href = url; a.download = "backup_integra_"+new Date().toISOString().slice(0,10)+".json";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(()=>URL.revokeObjectURL(url),15000);
    setBaixandoBackup("");
    showToast("Backup completo baixado — "+pacientes.length+" pacientes"+(prontuarioVisitas?" e o histórico do Prontuário.":"."));
  } catch(e) { setBaixandoBackup(""); showToast("Erro no backup: "+e.message,"error"); }
}

function ArquivoDriveSection({onCarregar}) {
  const logado = useDriveLogado();
  const [arquivos, setArquivos] = React.useState(null);
  const [erro, setErro] = React.useState(null);
  const [carregando, setCarregando] = React.useState(null);
  const [filtro, setFiltro] = React.useState("");
  const [selecionados, setSelecionados] = React.useState(new Set());
  const [excluindo, setExcluindo] = React.useState(false);
  const [ordenacao, setOrdenacao] = React.useState("recentes"); // "recentes" | "nome"
  const [confirmandoExclusao, setConfirmandoExclusao] = React.useState(null); // {ids:[...]} | null

  const [baixandoBackup, setBaixandoBackup] = React.useState("");
  const baixarBackupCompleto = () => executarBackupCompleto(setBaixandoBackup);

  const login = async () => {
    if(!window.location.hostname.includes("integra-clinica") && window.location.hostname !== "localhost") {
      window.location.href = GDRIVE_ORIGIN + window.location.pathname;
      return;
    }
    setErro(null);
    try {
      await gdriveEnsureScript();
      await gdriveLogin();
    } catch(e) {
      const msg = e&&e.message?e.message:"";
      setErro(msg.includes("cancelado")||msg.includes("access_denied")?"Use: integratrindade@gmail.com, arthurarioli@hotmail.com ou arthurfloripa.aac@gmail.com":"Erro: "+msg);
    }
  };

  const listar = async () => {
    try { setArquivos(await gdriveListarTodos()); } catch(e) { setErro(e.message); }
  };

  React.useEffect(()=>{ if(logado) listar(); },[logado]);
  React.useEffect(()=>{ const unsub = onDriveDataChanged(()=>{ if(logado) listar(); }); return unsub; },[logado]);

  const extrairNome = (fn) => {
    const m = fn.replace(/\.json$/,"").replace(/^integra_/,"").replace(/^(\d+|semcpf)_/,"").replace(/_[a-f0-9-]+$/,"").replace(/_/g," ");
    return m.charAt(0).toUpperCase()+m.slice(1);
  };

  const fmtData = (iso) => {
    if(!iso) return "";
    const d = new Date(iso);
    return d.toLocaleDateString("pt-BR")+" "+d.toLocaleTimeString("pt-BR",{hour:"2-digit",minute:"2-digit"});
  };

  const carregar = async (arq) => {
    setCarregando(arq.id);
    try { const dados = await gdriveCarregarArquivo(arq.id); if(onCarregar) onCarregar(dados, arq); } catch(e) { setErro("Erro: "+e.message); }
    setCarregando(null);
  };

  const toggleSel = (id) => { setSelecionados(prev => { const n = new Set(prev); if(n.has(id)) n.delete(id); else n.add(id); return n; }); };

  const executarExclusao = async (ids) => {
    setExcluindo(true);
    try {
      for(const id of ids) { await fetch("https://www.googleapis.com/drive/v3/files/"+id,{method:"DELETE",headers:{Authorization:"Bearer "+_gdriveToken}}); }
      setSelecionados(new Set());
      setArquivos(await gdriveListarTodos());
    } catch(e) { setErro("Erro ao excluir: "+e.message); }
    setExcluindo(false);
    setConfirmandoExclusao(null);
  };

  const excluirSelecionados = () => {
    if(!selecionados.size) return;
    setConfirmandoExclusao({ids:Array.from(selecionados)});
  };

  const excluirUnico = (id) => {
    setConfirmandoExclusao({ids:[id]});
  };

  const filtrados = arquivos ? arquivos.filter(a => !filtro || semAcento(extrairNome(a.name)).includes(semAcento(filtro)))
    .sort((a,b) => ordenacao==="nome" ? extrairNome(a.name).localeCompare(extrairNome(b.name),"pt-BR") : (b.createdTime||b.modifiedTime||"").localeCompare(a.createdTime||a.modifiedTime||"")) : [];

  if(!logado) return (
    <div style={{textAlign:"center",padding:20}}>
      <div onClick={login} style={{display:"inline-flex",alignItems:"center",gap:8,padding:"10px 18px",background:"#fff",border:"1px solid #dadce0",borderRadius:4,cursor:"pointer",fontSize:12,fontWeight:600,color:"#3c4043",boxShadow:"0 1px 3px rgba(0,0,0,0.12)"}}>
        <svg width="16" height="16" viewBox="0 0 48 48"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>
        Conectar ao Google Drive
      </div>
      {erro&&<div style={{fontSize:11,color:"#C62828",marginTop:8}}>{erro}</div>}
    </div>
  );

  return (
    <div>
      {confirmandoExclusao && <ModalConfirmarExclusao qtd={confirmandoExclusao.ids.length} onConfirmar={()=>executarExclusao(confirmandoExclusao.ids)} onCancelar={()=>setConfirmandoExclusao(null)}/>}
      <div style={{display:"flex",gap:10,alignItems:"center",marginBottom:10}}>
        <input value={filtro} onChange={e=>setFiltro(e.target.value)} placeholder="Buscar paciente..." style={{flex:1,padding:"12px 14px",border:"1px solid "+BORDER,borderRadius:5,fontSize:14,outline:"none"}}/>
        {filtrados.length>0&&<div onClick={()=>{if(selecionados.size===filtrados.length)setSelecionados(new Set());else setSelecionados(new Set(filtrados.map(a=>a.id)));}} style={{padding:"8px 12px",border:"1px solid "+BORDER,borderRadius:5,cursor:"pointer",fontSize:11,color:"#9A8060",whiteSpace:"nowrap"}}>{selecionados.size===filtrados.length?"Desmarcar":"Sel. tudo"}</div>}
        <div onClick={listar} style={{padding:"10px 14px",background:"#fff",border:"1px solid "+BORDER,borderRadius:5,cursor:"pointer",fontSize:13,color:"#9A8060"}}>↻</div>
        <div onClick={baixandoBackup?undefined:baixarBackupCompleto} title="Baixa para o seu computador uma cópia de todos os pacientes e do histórico do Prontuário" style={{padding:"9px 12px",background:"#fff",border:"1px solid "+GOLD,borderRadius:5,cursor:baixandoBackup?"default":"pointer",fontSize:11,fontWeight:700,color:GOLD_DARK,whiteSpace:"nowrap"}}>{baixandoBackup||"⬇ Backup"}</div>
        <div onClick={()=>{_gdriveToken=null;_gdriveFolderId=null;notifyDriveLogin();setArquivos(null);}} style={{fontSize:11,color:"#9A8060",cursor:"pointer",whiteSpace:"nowrap"}}>Sair</div>
      </div>
      <div style={{display:"flex",gap:6,marginBottom:14}}>
        <div onClick={()=>setOrdenacao("nome")} style={{padding:"4px 12px",borderRadius:20,fontSize:10,fontWeight:700,cursor:"pointer",border:"1px solid "+(ordenacao==="nome"?GOLD_DARK:BORDER),background:ordenacao==="nome"?GOLD_DARK:"#fff",color:ordenacao==="nome"?"#fff":"#9A8060"}}>Nome (A-Z)</div>
        <div onClick={()=>setOrdenacao("recentes")} style={{padding:"4px 12px",borderRadius:20,fontSize:10,fontWeight:700,cursor:"pointer",border:"1px solid "+(ordenacao==="recentes"?GOLD_DARK:BORDER),background:ordenacao==="recentes"?GOLD_DARK:"#fff",color:ordenacao==="recentes"?"#fff":"#9A8060"}}>Mais recentes</div>
      </div>
      {selecionados.size>0&&<div style={{display:"flex",alignItems:"center",gap:8,marginBottom:10,padding:"8px 12px",background:"#FFF0F0",border:"1px solid #E57373",borderRadius:5}}>
        <span style={{fontSize:12,color:"#C62828",flex:1}}>{selecionados.size} selecionado(s)</span>
        <div onClick={excluirSelecionados} style={{padding:"6px 12px",background:"#C62828",color:"#fff",borderRadius:4,cursor:excluindo?"default":"pointer",fontSize:11,fontWeight:600}}>{excluindo?"Excluindo...":"🗑 Excluir"}</div>
        <div onClick={()=>setSelecionados(new Set())} style={{fontSize:11,color:"#9A8060",cursor:"pointer"}}>✕</div>
      </div>}
      {erro&&<div style={{fontSize:12,color:"#C62828",marginBottom:10}}>{erro}</div>}
      {!arquivos&&<div style={{textAlign:"center",padding:30,color:"#9A8060",fontSize:12}}>Carregando...</div>}
      {arquivos&&<div style={{fontSize:11,color:"#9A8060",marginBottom:8}}>{arquivos.length} arquivo(s) na pasta</div>}
      {arquivos&&filtrados.length===0&&<div style={{textAlign:"center",padding:20,color:"#9A8060",fontSize:12}}>Nenhum arquivo encontrado</div>}
      {filtrados.map(arq=>{const sel=selecionados.has(arq.id);return(
        <div key={arq.id} style={{display:"flex",alignItems:"center",gap:12,padding:"14px 4px",borderBottom:"1px solid "+BORDER,background:sel?"#FFF8F0":"transparent"}}>
          <div onClick={()=>toggleSel(arq.id)} style={{width:22,height:22,borderRadius:4,border:"2px solid "+(sel?GOLD_DARK:BORDER),background:sel?GOLD:"#fff",display:"flex",alignItems:"center",justifyContent:"center",cursor:"pointer",flexShrink:0}}>{sel&&<span style={{fontSize:11,color:"#fff",fontWeight:900}}>✓</span>}</div>
          <div onClick={()=>carregar(arq)} style={{flex:1,minWidth:0,cursor:"pointer"}}>
            <div style={{fontSize:15,fontWeight:700,color:"#2A1538",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{extrairNome(arq.name)}</div>
            <div style={{fontSize:11,color:"#9A8060",marginTop:2}}>{fmtData(arq.modifiedTime)}</div>
          </div>
          {carregando===arq.id && <div style={{fontSize:11,color:PURPLE}}>Abrindo...</div>}
          <div onClick={()=>excluirUnico(arq.id)} style={{padding:"6px 10px",border:"1px solid #E57373",borderRadius:4,cursor:"pointer",fontSize:12,color:"#C62828",flexShrink:0}}>🗑</div>
        </div>
      );})}
    </div>
  );
}

function P4({onTotalChange, p4State, setP4State, modelos=[], setModelos, p3, setP3}) {
  const [showModelos, setShowModelos] = useState(false);
  const [nomeModelo, setNomeModelo] = useState("");
  const [categoriaModelo, setCategoriaModelo] = useState("");
  const [modeloEditandoId, setModeloEditandoId] = useState(null);
  const [salvandoModelo, setSalvandoModelo] = useState(false);
  const [modelosSel, setModelosSel] = useState(new Set());
  const defaultItens = PROC_BASE.map(p => ({
    id: p.id, ativo: false,
    valor: String(p.valorPadrao).replace(".", ","),
    dentes: [], subtipos: {},
    regiao: p.id === "profilaxia" ? "boca" : p.id === "clareamento" ? "boca" : null,
    qtd: 1,
  }));
  const itens = p4State.itens || defaultItens;
  const setItens = (val) => setP4State(prev => ({ ...prev, itens: typeof val === "function" ? val(prev.itens || defaultItens) : val }));
  const customProcs = p4State.customProcs || [];
  const setCustomProcs = (val) => setP4State(prev => {
    const raw = typeof val === "function" ? val(prev.customProcs || []) : val;
    // Deduplicar por ID (manter o último)
    const seen = new Set();
    const deduped = [];
    for(let i = raw.length - 1; i >= 0; i--) {
      const key = raw[i].id;
      if(!seen.has(key)) { seen.add(key); deduped.unshift(raw[i]); }
    }
    return { ...prev, customProcs: deduped };
  });

  // Procedimentos customizados de base (editáveis, como achados clínicos)
  const procsBase = p4State.procsBase || PROC_BASE.map(p => ({...p}));
  const setProcsBase = (val) => setP4State(prev => ({ ...prev, procsBase: typeof val === "function" ? val(prev.procsBase || PROC_BASE.map(p=>({...p}))) : val }));

  const [editandoProcs, setEditandoProcs] = useState(false);
  const [novoNome, setNovoNome] = useState("");
  const [novoValor, setNovoValor] = useState("");
  const [novoModo, setNovoModo] = useState("livre");
  const [novoObs, setNovoObs] = useState("");
  const [mostrarForm, setMostrarForm] = useState(false);

  const atualizarItem = (idx, novo) => {
    setItens(prev => prev.map((it, i) => i === idx ? novo : it));
  };

  const atualizarCustom = (idx, novo) => {
    if(idx < 0 && novo?.id) {
      // Tentar encontrar por ID
      setCustomProcs(prev => prev.map(it => it.id === novo.id ? novo : it));
    } else if(idx >= 0) {
      setCustomProcs(prev => prev.map((it, i) => i === idx ? novo : it));
    }
  };

  const adicionarCustom = (permanente=true) => {
    if (!novoNome.trim()) return;
    const novoId = "custom_" + Date.now();
    // Verificar se já existe procedimento com mesmo nome
    const existente = customProcs.find(c => c.nome.toLowerCase() === novoNome.trim().toLowerCase());
    if(existente) {
      setCustomProcs(prev => prev.map(c => c.id === existente.id ? {...c, ativo: true} : c));
    } else {
      setCustomProcs(prev => [...prev, {
        id: novoId,
        nome: novoNome.trim(),
        modo: novoModo,
        ativo: true,
        valor: novoValor || "0",
        obs: novoObs.trim(),
        dentes: [],
        regiao: novoModo === "regiao" ? "boca" : null,
        qtd: 1,
        _permanente: permanente,
      }]);
    }
    setNovoNome("");
    setNovoValor("");
    setNovoObs("");
    setMostrarForm(false);
  };

  const removerCustom = (idx) => {
    if(idx < 0) return;
    setCustomProcs(prev => prev.filter((_, i) => i !== idx));
  };

  const removerProcBase = (id) => {
    setProcsBase(prev => prev.filter(p => p.id !== id));
    // Remove item correspondente do itens
    setItens(prev => prev.filter(it => it.id !== id));
  };

  const editarNomeProcBase = (id, novoNomeVal) => {
    setProcsBase(prev => prev.map(p => p.id === id ? {...p, nome: novoNomeVal} : p));
  };

  // Calcular total
  const calcSubtotal = (item, proc) => {
    if (!item.ativo) return 0;
    if (proc.subtipos) {
      return Object.values(item.subtipos || {}).reduce((acc, st) => acc + parseMoeda(st.valor || "0"), 0);
    }
    const v = parseMoeda(item.valor);
    if (proc.modo === "dente") {
      if (item.valoresDente && Object.keys(item.valoresDente).length > 0) {
        return (item.dentes || []).reduce((acc, n) => acc + parseMoeda(item.valoresDente[n] || item.valor), 0);
      }
      return (item.dentes?.length || 0) * v;
    }
    if (proc.modo === "livre") return v;
    return v * (item.qtd || 1);
  };

  // Sincronizar itens quando procsBase mudar (novos procs adicionados)
  React.useEffect(() => {
    const ids = (p4State.itens || defaultItens).map(it => it.id);
    const novosProcs = procsBase.filter(p => !ids.includes(p.id));
    if (novosProcs.length > 0) {
      setItens(prev => [...(prev || defaultItens), ...novosProcs.map(p => ({
        id: p.id, ativo: false,
        valor: String(p.valorPadrao).replace(".", ","),
        dentes: [], subtipos: {},
        regiao: null, qtd: 1,
      }))]);
    }
  }, [procsBase.length]);

  const totalGeral = [
    ...itens.map((it) => {
      const proc = procsBase.find(p => p.id === it.id);
      return proc ? calcSubtotal(it, proc) : 0;
    }),
    ...customProcs.map(it => {
      if (!it.ativo) return 0;
      const v = parseMoeda(it.valor);
      return it.modo === "dente" ? (it.dentes?.length || 0) * v : v;
    }),
  ].reduce((a, b) => a + b, 0);

  React.useEffect(() => { if(onTotalChange) onTotalChange(totalGeral); }, [totalGeral]);
  const itensAtivos = (() => {
    const ids = new Set();
    const result = [];
    for(const it of [...itens.filter(i=>i.ativo), ...customProcs.filter(i=>i.ativo)]) {
      if(!ids.has(it.id)) { ids.add(it.id); result.push(it); }
    }
    return result;
  })();

  return (
    <div style={{ fontFamily: "'Outfit',system-ui,sans-serif", background: CREAM, minHeight: "100vh", paddingBottom: 40 }}>

      <div style={{ maxWidth: 620, margin: "0 auto", padding: "20px 16px" }}>

        {/* Total flutuante */}
        {totalGeral > 0 && (
          <div style={{
            background: "linear-gradient(135deg,#3D1F4E,#2A1538)", borderRadius: 4,
            padding: "14px 18px", marginBottom: 16,
            display: "flex", alignItems: "center", justifyContent: "space-between",
          }}>
            <div>
              <div style={{ fontSize: 9, letterSpacing: 2, textTransform: "uppercase", color: GOLD_LIGHT, marginBottom: 3 }}>
                Total do Tratamento
              </div>
              <div style={{ fontSize: 9, color: "rgba(255,255,255,0.5)" }}>
                {itensAtivos.length} procedimento{itensAtivos.length !== 1 ? "s" : ""} selecionado{itensAtivos.length !== 1 ? "s" : ""}
              </div>
            </div>
            <div style={{ fontFamily: "Georgia,serif", fontSize: 28, fontWeight: 700, color: "#fff" }}>
              {fmt(totalGeral)}
            </div>
          </div>
        )}

        {/* Procedimentos — chips igual achados clínicos */}
        <div style={{ background: "#fff", border: "1px solid " + BORDER, borderRadius: 4, padding: 18, marginBottom: 14 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 14, paddingBottom: 12, borderBottom: "1px solid " + BORDER }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <span style={{ fontSize: 11, letterSpacing: 2, textTransform: "uppercase", color: GOLD_DARK, fontWeight: 700 }}>Plano de Tratamento</span>
            </div>
            <div style={{ display: "flex", gap: 6 }}>
              <div onClick={() => setShowModelos(true)} style={{ fontSize: 11, color: PURPLE, cursor: "pointer", padding: "5px 14px", border: "1.5px solid " + PURPLE_LIGHT, borderRadius: 20, background: "#fff", fontWeight: 600 }}>
                📋 Modelos{modelos.length>0?" ("+modelos.length+")":""}
              </div>
              <div onClick={() => setEditandoProcs(!editandoProcs)} style={{ fontSize: 11, color: editandoProcs ? "#fff" : GOLD_DARK, cursor: "pointer", padding: "5px 14px", border: "1.5px solid " + GOLD, borderRadius: 20, background: editandoProcs ? GOLD_DARK : "#fff", fontWeight: 600 }}>
                {editandoProcs ? "✓ Concluir" : "✎ Editar"}
              </div>
            </div>
          </div>

          {/* Modelos de Orçamento — seção principal */}
          <div style={{marginBottom:6}}>
            <div style={{fontSize:10,letterSpacing:2,textTransform:"uppercase",color:PURPLE,fontWeight:700,marginBottom:10}}>📋 Modelos de Orçamento</div>
            {modelos.length===0?(
              <div style={{padding:20,border:"1px dashed "+BORDER,borderRadius:8,color:"#9A8060",fontSize:12,textAlign:"center"}}>Nenhum modelo salvo. Configure procedimentos e salve como modelo no Resumo.</div>
            ):(()=>{
              const cats = {};
              modelos.forEach(m=>{const cat=m.categoria||"Geral";if(!cats[cat])cats[cat]=[];cats[cat].push(m);});
              return Object.entries(cats).map(([cat,lista])=>(
                <div key={cat} style={{marginBottom:10}}>
                  <div style={{fontSize:9,letterSpacing:1.5,textTransform:"uppercase",color:GOLD_DARK,fontWeight:700,marginBottom:6,paddingBottom:4,borderBottom:"1px solid "+BORDER}}>{cat}</div>
                  <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:4}}>
                    {lista.map(m=>(
                      <div key={m.id} style={{padding:"8px 12px",border:"1px solid "+BORDER,borderRadius:8,background:CREAM,cursor:"pointer",display:"flex",justifyContent:"space-between",alignItems:"center"}} onClick={async()=>{
                        try{
                          if(m.itens){
                            const novosItens=(itens||[]).map(it=>({...it,ativo:false}));
                            m.itens.forEach(mi=>{
                              const idx2=novosItens.findIndex(x=>x.id===mi.id);
                              if(idx2>=0) novosItens[idx2]={...novosItens[idx2],...mi,ativo:true};
                              else if(mi.id&&mi.id.startsWith("custom_")){
                                const ec=(customProcs||[]).findIndex(c=>c.id===mi.id);
                                if(ec>=0) setCustomProcs(prev=>prev.map((c,i)=>i===ec?{...c,...mi,ativo:true}:c));
                                else setCustomProcs(prev=>{const byId=prev.findIndex(c=>c.id===mi.id);if(byId>=0)return prev.map((c,i)=>i===byId?{...c,...mi,ativo:true}:c);const byName=prev.findIndex(c=>c.nome&&mi.nome&&c.nome.toLowerCase()===mi.nome.toLowerCase());if(byName>=0)return prev.map((c,i)=>i===byName?{...c,...mi,ativo:true,id:c.id}:c);return[...prev,{...mi,ativo:true,_permanente:true}];});
                              }
                            });
                            setItens(novosItens);
                          }
                          if(m.p3Config&&setP3) setP3(m.p3Config);
                          setModeloEditandoId(m.id);
                          setNomeModelo(m.nome||"");
                          setCategoriaModelo(m.categoria||"");
                        }catch(e){alert("Erro: "+e.message);}
                      }}>
                        <div>
                          <div style={{fontSize:12,fontWeight:600,color:PURPLE}}>{m.nome}</div>
                          <div style={{fontSize:9,color:"#9A8060",marginTop:1}}>{(m.itens||[]).length} proc.</div>
                        </div>
                        <div style={{fontSize:10,color:PURPLE,fontWeight:600}}>Aplicar →</div>
                      </div>
                    ))}
                  </div>
                </div>
              ));
            })()}
          </div>

          {/* Procedimentos — campo compacto para adicionar */}
          <div style={{marginBottom:6}}>
            <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:8}}>
              <span style={{fontSize:9,letterSpacing:2,textTransform:"uppercase",color:GOLD_DARK,fontWeight:700}}>Procedimentos</span>
            </div>
            {/* Campo inline para adicionar procedimento */}
            <div style={{display:"flex",gap:6,marginBottom:8}}>
              <input
                style={{flex:1,padding:"8px 12px",border:"1px solid "+BORDER,borderRadius:6,fontSize:13,fontFamily:"inherit",outline:"none"}}
                value={novoNome} onChange={e=>setNovoNome(e.target.value)}
                onKeyDown={e=>{if(e.key==="Enter"&&novoNome.trim()){adicionarCustom(true);e.target.blur();}}}
                placeholder="Digite o nome do procedimento..."
              />
              {novoNome.trim()&&<div onClick={()=>adicionarCustom(true)} style={{padding:"8px 14px",background:GOLD,color:"#fff",borderRadius:6,cursor:"pointer",fontSize:12,fontWeight:600,whiteSpace:"nowrap"}}>+ Adicionar</div>}
            </div>
            {/* Chips apenas dos procedimentos CUSTOMIZADOS adicionados */}
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {[...customProcs.map(c => ({...c, isCustom: true}))].map((proc, idx) => {
              const isCustom = true;
              const itemIdx = -1;
              const item = customProcs.find(c => c.id === proc.id);
              const ativo = item?.ativo || false;
              const customIdx = isCustom ? customProcs.findIndex(c => c.id === proc.id) : -1;
              return (
                <div key={proc.id} style={{ position: "relative" }}>
                  {editandoProcs && (
                    <div onClick={() => isCustom ? removerCustom(customIdx) : removerProcBase(proc.id)}
                      style={{ position: "absolute", top: -6, right: -6, width: 16, height: 16, borderRadius: "50%", background: "#9A8060", color: "#fff", fontSize: 9, display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", zIndex: 10, lineHeight: 1 }}>✕</div>
                  )}
                  <div
                    onClick={() => {
                      if (editandoProcs) return;
                      const newAtivo = !ativo;
                      if (isCustom) {
                        atualizarCustom(customIdx, { ...item, ativo: newAtivo });
                      } else {
                        setItens(prev => {
                          const arr = prev || [];
                          const existIdx = arr.findIndex(x => x.id === proc.id);
                          if(existIdx >= 0) {
                            return arr.map((x,i) => i === existIdx ? {...x, ativo: newAtivo} : x);
                          } else {
                            return [...arr, { id: proc.id, ativo: true, valor: String(proc.valorPadrao||0).replace(".", ","), dentes: [], subtipos: {}, regiao: null, qtd: 1 }];
                          }
                        });
                      }
                    }}
                    style={{
                      padding: "7px 14px", borderRadius: 20, fontSize: 12, cursor: "pointer",
                      border: "2px solid " + (ativo ? GOLD_DARK : BORDER),
                      background: ativo ? GOLD : "#fff",
                      color: ativo ? "#fff" : "#5C4A2A",
                      fontWeight: ativo ? 700 : 400,
                      display: "flex", alignItems: "center", gap: 6,
                      transition: "all 0.15s",
                    }}>
                    <div style={{ width: 8, height: 8, borderRadius: "50%", background: ativo ? "#fff" : BORDER, flexShrink: 0 }} />
                    {editandoProcs ? (
                      <input
                        spellCheck={false} style={{ background: "transparent", border: "none", outline: "none", fontSize: 12, fontWeight: ativo ? 700 : 400, color: ativo ? "#fff" : "#5C4A2A", fontFamily: "inherit", width: Math.max(60, proc.nome.length * 7) + "px", cursor: "text" }}
                        value={proc.nome}
                        onClick={e => e.stopPropagation()}
                        onChange={e => isCustom
                          ? atualizarCustom(customIdx, { ...customProcs[customIdx], nome: e.target.value })
                          : editarNomeProcBase(proc.id, e.target.value)
                        }
                      />
                    ) : (
                      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        <span>{proc.nome}</span>
                        {item?.anotacao&&<span style={{fontSize:8,color:ativo?"rgba(255,255,255,0.6)":"#9A8060",fontStyle:"italic",maxWidth:120,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>({item.anotacao})</span>}
                        {ativo && !proc.subtipos && (
                          <div onClick={e => e.stopPropagation()} style={{ display: "flex", alignItems: "center", gap: 3 }}>
                            <span style={{ fontSize: 10, color: ativo?"rgba(255,255,255,0.7)":"#9A8060", marginLeft: 4 }}>R$</span>
                            <input
                              style={{ width: 64, padding: "2px 4px", background: ativo?"rgba(255,255,255,0.15)":"rgba(0,0,0,0.04)", border: "1px solid "+(ativo?"rgba(255,255,255,0.3)":BORDER), borderRadius: 3, fontSize: 11, fontWeight: 700, color: ativo?"#fff":"#5C4A2A", outline: "none", fontFamily: "inherit", textAlign: "right" }}
                              value={isCustom?(customProcs[customIdx]?.valor||""):(item?.valor || "")}
                              onChange={e => {
                                const v = e.target.value.replace(/[^0-9,]/g, "");
                                if (isCustom) atualizarCustom(customIdx, {...customProcs[customIdx], valor:v});
                                else { const idx2 = itens.findIndex(x => x.id === proc.id); if(idx2>=0) atualizarItem(idx2, {...item, valor:v}); }
                              }}
                              placeholder="0,00"
                            />
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
            {/* Botão + Novo */}
            {editandoProcs && (
              <div onClick={() => setMostrarForm(true)} style={{ padding: "7px 14px", borderRadius: 20, fontSize: 12, cursor: "pointer", border: "2px dashed " + BORDER, color: GOLD_DARK, fontWeight: 600, display: "flex", alignItems: "center", gap: 6 }}>
                + Novo
              </div>
            )}
          </div>

          {/* Painel de detalhe do procedimento selecionado */}
          {itens.filter(it => it.ativo).map((it) => {
            const proc = procsBase.find(p => p.id === it.id);
            if (!proc) return null;
            const itemIdx = itens.findIndex(x => x.id === it.id);
            return (
              <div key={it.id} style={{ marginBottom: 10, border: "1px solid " + GOLD_LIGHT, borderRadius: 4, overflow: "hidden" }}>
                <ProcedimentoItem
                  proc={proc}
                  item={it}
                  onChange={novo => atualizarItem(itemIdx, novo)}
                />
              </div>
            );
          })}
          {customProcs.filter(it => it.ativo).map((it, i) => {
            const proc = { id: it.id, nome: it.nome, modo: it.modo, valorPadrao: 0 };
            return (
              <div key={it.id} style={{ marginBottom: 10, border: "1px solid " + GOLD_LIGHT, borderRadius: 4, overflow: "hidden" }}>
                <ProcedimentoItem
                  proc={proc}
                  item={it}
                  editavel={true}
                  onChange={novo => {
                    // Se modo mudou, atualizar também no proc via atualizarCustom
                    if(novo.modo && novo.modo !== proc.modo) {
                      atualizarCustom(i, {...novo});
                    } else {
                      atualizarCustom(i, novo);
                    }
                  }}
                />
              </div>
            );
          })}
              </div>
          </div>

        {/* Formulário adicionar */}
        {mostrarForm && <div style={{ background: "#fff", border: "1px solid " + GOLD, borderRadius: 8, padding: 18, marginBottom: 14 }}>
          <div style={{fontSize:13,fontWeight:700,color:GOLD_DARK,marginBottom:12}}>Novo Procedimento</div>
          <input
            style={{ width:"100%",padding: "12px 14px", border: "1px solid " + BORDER, borderRadius: 6, fontSize: 14, outline: "none", fontFamily: "inherit",marginBottom:12 }}
            value={novoNome}
            onChange={e => setNovoNome(e.target.value)}
            spellCheck={false} placeholder="Nome do procedimento (ex: Faceta de porcelana)"
            autoFocus
          />
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <div onClick={()=>{if(!novoNome.trim())return;adicionarCustom(true);}} style={{
              flex: 1, padding: "11px", borderRadius: 6, background: GOLD_DARK,
              color: "#fff", fontSize: 12, fontWeight: 700, cursor: "pointer", textAlign: "center",
            }}>+ Adicionar procedimento</div>
            <div onClick={() => { setMostrarForm(false); setNovoNome(""); }} style={{
              padding: "11px 16px", borderRadius: 6, border: "1px solid " + BORDER,
              color: "#9A8060", fontSize: 12, cursor: "pointer", textAlign: "center",
            }}>Cancelar</div>
          </div>
        </div>}

        {/* Resumo */}
        {itensAtivos.length > 0 && (
          <div style={{ background: "#fff", border: "1px solid " + BORDER, borderRadius: 4, padding: 18 }}>
            <SectionTitle>Resumo do Plano</SectionTitle>
            <div style={{ display: "flex", flexDirection: "column", gap: 0 }}>
              {(()=>{
                // Combinar itens ativos + customProcs ativos em lista unificada
                const ativos = [
                  ...itens.filter(it=>it.ativo).map(it=>{const proc=procsBase.find(p=>p.id===it.id);return proc?{...it,nome:proc.nome,_proc:proc,_tipo:"base"}:null;}).filter(Boolean),
                  ...customProcs.filter(it=>it.ativo).map(it=>({...it,_proc:null,_tipo:"custom"}))
                ];
                // Ordenar por ordemProcs se existir
                const ordem = p4State?.ordemProcs || [];
                const ordenados = ordem.length > 0
                  ? [...ativos].sort((a,b)=>{const ia=ordem.indexOf(a.id);const ib=ordem.indexOf(b.id);if(ia===-1&&ib===-1)return 0;if(ia===-1)return 1;if(ib===-1)return -1;return ia-ib;})
                  : ativos;

                const mover = (idx, dir) => {
                  const ids = ordenados.map(x=>x.id);
                  const ni = idx + dir;
                  if(ni < 0 || ni >= ids.length) return;
                  [ids[idx], ids[ni]] = [ids[ni], ids[idx]];
                  setP4State(prev=>({...prev, ordemProcs: ids}));
                };

                return ordenados.map((it, idx) => {
                  const proc = it._proc;
                  const v = parseMoeda(it.valor);
                  const sub = proc
                    ? calcSubtotal(it, proc)
                    : (it.modo === "dente" ? (it.dentes?.length || 0) * v : v);
                  const desc = proc
                    ? (proc.subtipos
                      ? Object.keys(it.subtipos||{}).map(id=>proc.subtipos.find(s=>s.id===id)?.label).filter(Boolean).join(" + ")||""
                      : proc.modo === "dente"
                      ? (it.dentes?.length > 0 ? it.dentes.sort((a,b)=>a-b).join(", ") : "")
                      : "")
                    : (it.modo === "livre" ? "" : it.modo === "dente" ? (it.dentes?.length > 0 ? it.dentes.join(", ") : "") : "");
                  return (
                    <div key={it.id} style={{ display: "flex", alignItems: "center", padding: "10px 0", borderBottom: "1px solid " + BORDER, gap: 8 }}>
                      <div style={{display:"flex",flexDirection:"column",gap:2}}>
                        <div onClick={()=>mover(idx,-1)} style={{cursor:idx>0?"pointer":"default",color:idx>0?GOLD_DARK:"#ddd",fontSize:14,lineHeight:1,userSelect:"none"}}>▲</div>
                        <div onClick={()=>mover(idx,1)} style={{cursor:idx<ordenados.length-1?"pointer":"default",color:idx<ordenados.length-1?GOLD_DARK:"#ddd",fontSize:14,lineHeight:1,userSelect:"none"}}>▼</div>
                      </div>
                      <div style={{flex:1}}>
                        <div style={{ fontSize: 12, fontWeight: 600, color: "#1C1410" }}>{it.nome}</div>
                        {desc && <div style={{ fontSize: 10, color: "#9A8060", marginTop: 2 }}>{desc}</div>}
                      </div>
                      <div style={{ fontSize: 13, fontWeight: 700, color: GOLD_DARK, flexShrink: 0 }}>{fmt(sub)}</div>
                    </div>
                  );
                });
              })()}
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", paddingTop: 12, marginTop: 4 }}>
                <span style={{ fontSize: 11, fontWeight: 700, color: "#1C1410", letterSpacing: 1 }}>TOTAL</span>
                <span style={{ fontFamily: "Georgia,serif", fontSize: 22, fontWeight: 700, color: GOLD_DARK }}>{fmt(totalGeral)}</span>
              </div>
              {/* Toggle modo de apresentação */}
              {(itens.filter(i=>i.ativo).length + customProcs.filter(i=>i.ativo).length) > 1 && (
              <div style={{marginTop:14,paddingTop:12,borderTop:"1px solid "+BORDER}}>
                <div style={{fontSize:9,letterSpacing:2,textTransform:"uppercase",color:GOLD_DARK,fontWeight:700,marginBottom:8}}>Modo de apresentação no relatório</div>
                <div style={{display:"flex",gap:6,flexWrap:"wrap"}}>
                  {[["soma","Soma tudo"],["separado","Separado"],["ambos","Ambos"]].map(([k,l])=>(
                    <div key={k} onClick={()=>{if(setP3)setP3({modoRel:k});}} style={{padding:"6px 14px",borderRadius:20,fontSize:11,cursor:"pointer",border:"1.5px solid "+((p3?.modoRel||"soma")===k?PURPLE:BORDER),background:(p3?.modoRel||"soma")===k?PURPLE:"#fff",color:(p3?.modoRel||"soma")===k?"#fff":"#5C4A2A",fontWeight:(p3?.modoRel||"soma")===k?700:400}}>{l}</div>
                  ))}
                </div>
                {(p3?.modoRel==="soma"||p3?.modoRel==="ambos")&&(
                  <div style={{marginTop:8,fontSize:10,color:"#9A8060",padding:"8px 12px",background:"#F3EDF6",borderRadius:6}}>
                    O orçamento geral (soma de todos) é configurado na aba <strong style={{color:PURPLE}}>Calculadora</strong>.
                  </div>
                )}
                {p3?.modoRel==="separado"&&(
                  <div style={{marginTop:8,fontSize:10,color:"#9A8060",padding:"8px 12px",background:GOLD_PALE,borderRadius:6}}>
                    Cada procedimento apresenta seu orçamento individual. Configure clicando em <strong style={{color:GOLD_DARK}}>Formas de pagamento</strong> em cada procedimento acima.
                  </div>
                )}
              </div>
              )}
              {/* Salvar como modelo */}
              <div style={{marginTop:12,display:"flex",flexDirection:"column",gap:6}}>
                {modeloEditandoId && (
                  <div style={{display:"flex",alignItems:"center",gap:8,fontSize:11,color:PURPLE,background:"#F3EDF6",padding:"6px 10px",borderRadius:6}}>
                    <span>✎ Editando o modelo salvo — mudar o nome vai <strong>renomear</strong> este modelo, não criar outro</span>
                    <span onClick={()=>{setModeloEditandoId(null);setNomeModelo("");setCategoriaModelo("");}} style={{marginLeft:"auto",cursor:"pointer",fontWeight:700}}>✕</span>
                  </div>
                )}
                <div style={{display:"flex",gap:6}}>
                  <input value={nomeModelo||[...itens.filter(i=>i.ativo).map(i=>{const p=procsBase.find(pp=>pp.id===i.id);return p?p.nome:i.id;}),...customProcs.filter(i=>i.ativo).map(i=>i.nome)].join(" + ")} onChange={e=>setNomeModelo(e.target.value)} placeholder="Nome do modelo" style={{flex:2,padding:"8px 10px",border:"1px solid "+PURPLE_LIGHT,borderRadius:6,fontSize:12,fontFamily:"inherit",outline:"none"}}/>
                  <input value={categoriaModelo} onChange={e=>setCategoriaModelo(e.target.value)} placeholder="Categoria (ex: Ortodontia)" list="categorias-modelos" style={{flex:1,padding:"8px 10px",border:"1px solid "+BORDER,borderRadius:6,fontSize:11,fontFamily:"inherit",outline:"none"}}/>
                  <datalist id="categorias-modelos">{[...new Set(modelos.map(m=>m.categoria||"Geral"))].map(c=><option key={c} value={c}/>)}</datalist>
                <div onClick={async()=>{
                  const nomeAuto=[...itens.filter(i=>i.ativo).map(i=>{const p=procsBase.find(pp=>pp.id===i.id);return p?p.nome:i.id;}),...customProcs.filter(i=>i.ativo).map(i=>i.nome)].join(" + ");
                  const nomeFinal=(nomeModelo||nomeAuto).trim();
                  if(!nomeFinal) return;
                  // Prioriza o modelo que está sendo editado (por ID) em vez de comparar só pelo nome —
                  // assim, renomear um modelo já salvo atualiza ele mesmo, em vez de criar uma cópia nova.
                  const editandoModelo = modeloEditandoId ? modelos.find(m=>m.id===modeloEditandoId) : null;
                  const conflitoOutroNome = modelos.find(m=>m.nome.toLowerCase()===nomeFinal.toLowerCase() && m.id!==modeloEditandoId);
                  setSalvandoModelo(true);
                  try{
                    const ativos=[...itens.filter(i=>i.ativo),...customProcs.filter(i=>i.ativo)];
                    const p3Data=p3?JSON.parse(JSON.stringify({vb:p3.vb,ds:p3.ds,dc:p3.dc,fc:p3.fc,entrada:p3.entrada,entradaTipo:p3.entradaTipo,entradaVal:p3.entradaVal,saldoTipo:p3.saldoTipo,cp:p3.cp,ci:p3.ci,bp:p3.bp,bj:p3.bj,bi:p3.bi,quemPaga:p3.quemPaga,boletoComDesconto:p3.boletoComDesconto,plano:p3.plano,modoRel:p3.modoRel})):null;
                    if(editandoModelo && !conflitoOutroNome){
                      // Atualiza o próprio modelo em edição — inclusive se o nome mudou (renomear de verdade)
                      const novos=await salvarModeloProcedimento({...editandoModelo,nome:nomeFinal,categoria:categoriaModelo||"Geral",itens:JSON.parse(JSON.stringify(ativos)),p3Config:p3Data,criadoEm:new Date().toISOString()},modelos);
                      setModelos(novos);
                    } else if(conflitoOutroNome){
                      const escolha=prompt("Modelo \""+nomeFinal+"\" já existe.\n1 = Sobrepor\n2 = Duplicar\n3 = Cancelar");
                      if(!escolha||escolha==="3"){setSalvandoModelo(false);return;}
                      if(escolha==="1"){
                        const novos=await salvarModeloProcedimento({...conflitoOutroNome,itens:JSON.parse(JSON.stringify(ativos)),p3Config:p3Data,criadoEm:new Date().toISOString()},modelos);
                        setModelos(novos);
                      } else {
                        const novos=await salvarModeloProcedimento({id:"modelo_"+Date.now(),nome:nomeFinal+" (cópia)",categoria:categoriaModelo||"Geral",criadoEm:new Date().toISOString(),itens:JSON.parse(JSON.stringify(ativos)),p3Config:p3Data},modelos);
                        setModelos(novos);
                      }
                    } else {
                      const novos=await salvarModeloProcedimento({id:"modelo_"+Date.now(),nome:nomeFinal,categoria:categoriaModelo||"Geral",criadoEm:new Date().toISOString(),itens:JSON.parse(JSON.stringify(ativos)),p3Config:p3Data},modelos);
                      setModelos(novos);
                    }
                    setNomeModelo(""); setCategoriaModelo(""); setModeloEditandoId(null);
                  }catch(e){alert("Erro: "+e.message);}
                  setSalvandoModelo(false);
                }} style={{padding:"8px 14px",background:PURPLE,color:"#fff",borderRadius:6,cursor:"pointer",fontSize:11,fontWeight:600,whiteSpace:"nowrap"}}>
                  📋 Salvar modelo
                </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Modal de modelos salvos */}
        {showModelos&&(
          <div style={{position:"fixed",top:0,left:0,right:0,bottom:0,background:"rgba(0,0,0,0.5)",zIndex:700,display:"flex",alignItems:"center",justifyContent:"center",padding:16}} onClick={()=>{setShowModelos(false);setModelosSel(new Set());}}>
            <div onClick={e=>e.stopPropagation()} style={{background:"#fff",borderRadius:12,maxWidth:500,width:"95%",maxHeight:"80vh",display:"flex",flexDirection:"column",boxShadow:"0 8px 32px rgba(0,0,0,0.3)"}}>
              <div style={{padding:"18px 20px",borderBottom:"1.5px solid "+BORDER,display:"flex",justifyContent:"space-between",alignItems:"center"}}>
                <div style={{fontSize:16,fontWeight:700,color:PURPLE}}>📋 Modelos de Orçamento</div>
                <div style={{display:"flex",alignItems:"center",gap:10}}>
                  {modelosSel.size>0&&(
                    <div onClick={async()=>{
                      if(!confirm("Excluir "+modelosSel.size+" modelo(s) selecionado(s)?")) return;
                      try{let novos=[...modelos];for(const id of modelosSel){novos=novos.filter(m=>m.id!==id);}
                      try{localStorage.setItem("integra_modelos_v1",JSON.stringify(novos));}catch(e){}
                      fbSalvarModelos(novos).catch(()=>{});gdriveSalvarModelos(novos);
                      setModelos(novos);setModelosSel(new Set());}catch(e){alert("Erro: "+e.message);}
                    }} style={{padding:"6px 12px",background:"#C62828",color:"#fff",borderRadius:6,cursor:"pointer",fontSize:10,fontWeight:600}}>
                      Excluir {modelosSel.size} selecionado(s)
                    </div>
                  )}
                  <div onClick={()=>{setShowModelos(false);setModelosSel(new Set());}} style={{cursor:"pointer",color:"#9A8060",fontSize:18}}>✕</div>
                </div>
              </div>
              <div style={{padding:"12px 20px",overflowY:"auto",flex:1}}>
                <datalist id="cat-list-modal">{[...new Set(modelos.map(m=>m.categoria||"Geral"))].map(c=><option key={c} value={c}/>)}</datalist>
                {modelos.length===0?(
                  <div style={{textAlign:"center",padding:30,color:"#9A8060",fontSize:13}}>Nenhum modelo salvo. Adicione procedimentos e clique em "Salvar como modelo".</div>
                ):modelos.map(m=>(
                  <div key={m.id} style={{padding:"12px 14px",border:"1px solid "+(modelosSel.has(m.id)?"#E57373":BORDER),borderRadius:8,marginBottom:8,background:modelosSel.has(m.id)?"#FFF5F5":CREAM}}>
                    <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:6}}>
                      <input type="checkbox" checked={modelosSel.has(m.id)} onChange={()=>{const ns=new Set(modelosSel);if(ns.has(m.id))ns.delete(m.id);else ns.add(m.id);setModelosSel(ns);}} style={{width:16,height:16,cursor:"pointer"}}/>
                      <div style={{flex:1}}>
                        <div style={{fontSize:14,fontWeight:700,color:PURPLE}}>{m.nome}</div>
                        <div style={{fontSize:10,color:"#9A8060"}}>{m.criadoEm?new Date(m.criadoEm).toLocaleDateString("pt-BR"):""} · {(m.itens||[]).length} procedimento(s)</div>
                      </div>
                      <div style={{display:"flex",alignItems:"center",gap:4}}>
                        <span style={{fontSize:9,color:"#9A8060"}}>Pasta:</span>
                        <input
                          style={{width:100,padding:"3px 6px",border:"1px solid "+BORDER,borderRadius:4,fontSize:10,fontFamily:"inherit",outline:"none"}}
                          defaultValue={m.categoria||"Geral"}
                          list="cat-list-modal"
                          onBlur={async(e)=>{
                            const newCat=e.target.value.trim()||"Geral";
                            if(newCat!==(m.categoria||"Geral")){
                              const novos=modelos.map(mx=>mx.id===m.id?{...mx,categoria:newCat}:mx);
                              try{localStorage.setItem("integra_modelos_v1",JSON.stringify(novos));}catch(ex){}
                              fbSalvarModelos(novos).catch(()=>{});gdriveSalvarModelos(novos);
                              setModelos(novos);
                            }
                          }}
                        />
                      </div>
                    </div>
                    <div style={{display:"flex",gap:6}}>
                      <div onClick={async()=>{
                        try{
                          if(m.itens){
                            const novosItens=(itens||[]).map(it=>({...it,ativo:false}));
                            m.itens.forEach(mi=>{
                              const idx2=novosItens.findIndex(x=>x.id===mi.id);
                              if(idx2>=0) novosItens[idx2]={...novosItens[idx2],...mi,ativo:true};
                              else{
                                const isC=mi.id&&mi.id.startsWith("custom_");
                                if(isC){
                                  const ec=(customProcs||[]).findIndex(c=>c.id===mi.id);
                                  if(ec>=0) setCustomProcs(prev=>prev.map((c,i)=>i===ec?{...c,...mi,ativo:true}:c));
                                  else setCustomProcs(prev=>{const byId=prev.findIndex(c=>c.id===mi.id);if(byId>=0)return prev.map((c,i)=>i===byId?{...c,...mi,ativo:true}:c);const byName=prev.findIndex(c=>c.nome&&mi.nome&&c.nome.toLowerCase()===mi.nome.toLowerCase());if(byName>=0)return prev.map((c,i)=>i===byName?{...c,...mi,ativo:true,id:c.id}:c);return[...prev,{...mi,ativo:true,_permanente:true}];});
                                }
                              }
                            });
                            setItens(novosItens);
                          }
                          if(m.p3Config&&setP3) setP3(m.p3Config);
                          setModeloEditandoId(m.id);
                          setNomeModelo(m.nome||"");
                          setCategoriaModelo(m.categoria||"");
                          setShowModelos(false);setModelosSel(new Set());
                        }catch(e){alert("Erro ao aplicar: "+e.message);}
                      }} style={{flex:1,padding:"8px",background:PURPLE,color:"#fff",borderRadius:6,cursor:"pointer",fontSize:11,fontWeight:600,textAlign:"center"}}>
                        Aplicar
                      </div>
                      <div onClick={async()=>{
                        const nn=prompt("Nome da cópia:",m.nome+" (cópia)");
                        if(!nn||!nn.trim()) return;
                        try{
                          const copia={...JSON.parse(JSON.stringify(m)),id:"modelo_"+Date.now(),nome:nn.trim(),criadoEm:new Date().toISOString()};
                          const novos=await salvarModeloProcedimento(copia,modelos);
                          setModelos(novos);
                        }catch(e){alert("Erro: "+e.message);}
                      }} style={{padding:"8px 12px",border:"1px solid "+BORDER,borderRadius:6,cursor:"pointer",fontSize:11,color:"#5C4A2A",textAlign:"center"}}>
                        Duplicar
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
function descreverRegiao(dentes, comNomes=false) {
  const sup = [18,17,16,15,14,13,12,11,21,22,23,24,25,26,27,28];
  const inf = [48,47,46,45,44,43,42,41,31,32,33,34,35,36,37,38];
  const antSup = [13,12,11,21,22,23], antInf = [43,42,41,31,32,33];
  const pdSup = [18,17,16,15,14], pdInf = [48,47,46,45,44];
  const peSup = [28,27,26,25,24], peInf = [38,37,36,35,34];
  const dentesSet = new Set(dentes);
  const todosEm = arr => arr.every(d => dentesSet.has(d));
  const algumEm = arr => arr.some(d => dentesSet.has(d));
  if (todosEm([...sup,...inf])) return "Boca toda";
  if (todosEm(sup) && !algumEm(inf)) return "Arcada superior";
  if (todosEm(inf) && !algumEm(sup)) return "Arcada inferior";
  const partes = [];
  const antSupOk = todosEm(antSup), antInfOk = todosEm(antInf);
  const pdSupOk = todosEm(pdSup), pdInfOk = todosEm(pdInf);
  const peSupOk = todosEm(peSup), peInfOk = todosEm(peInf);
  if (antSupOk && antInfOk) partes.push("Região anterior");
  else if (antSupOk) partes.push("Anterior superior");
  else if (antInfOk) partes.push("Anterior inferior");
  if (pdSupOk && pdInfOk) partes.push("Post. direita");
  else if (pdSupOk) partes.push("Post. direita superior");
  else if (pdInfOk) partes.push("Post. direita inferior");
  if (peSupOk && peInfOk) partes.push("Post. esquerda");
  else if (peSupOk) partes.push("Post. esquerda superior");
  else if (peInfOk) partes.push("Post. esquerda inferior");
  if (partes.length > 0) return partes.join(", ");
  if(comNomes) return dentes.sort((a,b)=>a-b).map(n=>nomeDente(n)).join("\n");
  return "Dente"+(dentes.length>1?"s":"")+": "+dentes.sort((a,b)=>a-b).join(", ");
}


// ── RELATÓRIO COMPLETO ──
const ACHADOS_MAP = {gengivite:"Gengivite",carie_ativa:"Cárie ativa",suspeita_carie:"Suspeita de cárie",perda_ossea:"Perda óssea",retracao:"Retração gengival",desgaste:"Desgaste dentário",erosao:"Erosão dentária",fratura:"Fratura dentária",ausente:"Dentes ausentes"};
const ACH_CORES = {gengivite:"#E57373",carie_ativa:"#8D6E63",suspeita_carie:"#FFB74D",perda_ossea:"#7986CB",retracao:"#F06292",desgaste:"#4DB6AC",erosao:"#81C784",fratura:"#FF8A65",ausente:"#90A4AE"};

// ─── AVISO: seção do Relatório editada à mão x dados do orçamento ───
// Impressão digital (texto) dos dados que alimentam cada seção; campos de tela (começam com "_") ficam de fora.
function estavelRel(v) {
  if(v===null||v===undefined) return "null";
  if(Array.isArray(v)) return "["+v.map(estavelRel).join(",")+"]";
  if(typeof v==="object") return "{"+Object.keys(v).filter(k=>!k.startsWith("_")&&v[k]!==undefined&&typeof v[k]!=="function").sort().map(k=>JSON.stringify(k)+":"+estavelRel(v[k])).join(",")+"}";
  return JSON.stringify(v);
}
function hashTextoRel(t) { let h=5381; for(let i=0;i<t.length;i++){ h=((h<<5)+h+t.charCodeAt(i))|0; } return (h>>>0).toString(36)+":"+t.length; }
function fpRelatorio(p2, p3, p4State) {
  const {relatorioAjustes, modoRel, ordemAlternativas, ...p3Dados} = p3||{};
  return {
    avaliacao: hashTextoRel(estavelRel(p2||{})),
    plano: hashTextoRel(estavelRel(p4State||{})),
    proposta: hashTextoRel(estavelRel([p3Dados, p4State||{}])),
  };
}
const NOMES_SECOES_REL = {avaliacao:"Avaliação Clínica", plano:"Plano de Tratamento", proposta:"Proposta de Investimento"};
function secoesEditadasRel(ajustes) { const t=(ajustes&&ajustes.textos)||{}; return ["avaliacao","plano","proposta"].filter(id=>t[id]); }
// Defasada = editada à mão e, depois da edição, os dados de origem mudaram (edições antigas, sem referência, não entram).
function secoesDefasadasRel(ajustes, fp) { const b=(ajustes&&ajustes.base)||{}; return secoesEditadasRel(ajustes).filter(id=>b[id]&&b[id]!==fp[id]); }

// v3.0
function SecaoEditavel({id, titulo, ordem, setAjustes, ajustes, editMode, fpAtual, children}) {
  const idx = ordem.indexOf(id);
  const override = (ajustes.textos||{})[id] || "";
  const ref = React.useRef(null);
  const mover = (dir) => {
    const alvo = idx + dir;
    if(alvo<0 || alvo>=ordem.length) return;
    const nova = [...ordem];
    [nova[idx],nova[alvo]] = [nova[alvo],nova[idx]];
    setAjustes({...ajustes, ordem:nova});
  };
  const registrarInicio = () => { if(ref.current) ref.current.dataset.inicial = ref.current.innerHTML; };
  const salvarEdicao = () => {
    if(!ref.current) return;
    // Só grava se algo mudou de verdade (antes, clicar dentro e fora já "congelava" a seção).
    if(ref.current.dataset.inicial !== undefined && ref.current.dataset.inicial === ref.current.innerHTML) return;
    setAjustes({...ajustes, textos:{...(ajustes.textos||{}), [id]: ref.current.innerHTML}, base:{...(ajustes.base||{}), [id]: fpAtual}});
  };
  const restaurarPadrao = () => {
    const base={...(ajustes.base||{})}; delete base[id];
    setAjustes({...ajustes, textos:{...(ajustes.textos||{}), [id]:""}, base});
  };
  return (
    <div style={{order: idx}}>
      {editMode && (
        <div className="no-print" style={{display:"flex",gap:6,alignItems:"center",marginBottom:6,marginTop:14,padding:"6px 10px",background:"#F3EDF6",borderRadius:6,border:"1px dashed "+PURPLE}}>
          <span style={{fontSize:10,fontWeight:700,color:PURPLE,flex:1}}>{titulo}</span>
          <div onClick={()=>mover(-1)} style={{cursor:idx<=0?"default":"pointer",opacity:idx<=0?0.3:1,fontSize:16,color:PURPLE,padding:"2px 8px"}}>▲</div>
          <div onClick={()=>mover(1)} style={{cursor:idx>=ordem.length-1?"default":"pointer",opacity:idx>=ordem.length-1?0.3:1,fontSize:16,color:PURPLE,padding:"2px 8px"}}>▼</div>
          {override && <span style={{fontSize:9,color:"#7A5C00",background:"#FFF3CD",border:"1px solid #E0B84C",borderRadius:10,padding:"2px 8px",whiteSpace:"nowrap"}}>editado à mão</span>}
          {override && <div onClick={restaurarPadrao} style={{fontSize:10,color:"#C62828",cursor:"pointer",padding:"4px 8px",whiteSpace:"nowrap"}}>↺ Restaurar padrão</div>}
        </div>
      )}
      {editMode ? (
        override ? (
          <div ref={ref} contentEditable suppressContentEditableWarning onFocus={registrarInicio} onBlur={salvarEdicao} style={{outline:"1.5px dashed "+PURPLE,outlineOffset:6,cursor:"text",borderRadius:4}} dangerouslySetInnerHTML={{__html:override}}/>
        ) : (
          <div ref={ref} contentEditable suppressContentEditableWarning onFocus={registrarInicio} onBlur={salvarEdicao} style={{outline:"1.5px dashed "+PURPLE,outlineOffset:6,cursor:"text",borderRadius:4}}>{children}</div>
        )
      ) : (
        override ? <div dangerouslySetInnerHTML={{__html:override}}/> : children
      )}
    </div>
  );
}

function Relatorio({p1,p2,p3,p4State,onSalvar,salvoOk,isPreview=false,onSetModoRel,onCarregarDrive,onAjustesChange,onOrdemAlternativasChange}) {
  const [editModeRelatorio, setEditModeRelatorio] = React.useState(false);
  const ORDEM_PADRAO_REL = ["avaliacao","plano","proposta"];
  const ajustesRel = p3.relatorioAjustes && Array.isArray(p3.relatorioAjustes.ordem) && p3.relatorioAjustes.ordem.length===3
    ? p3.relatorioAjustes
    : {ordem: ORDEM_PADRAO_REL, textos:{}};
  // Histórico próprio do modo "Editar relatório" (desfazer/refazer), separado do resto do atendimento
  const [histRel, setHistRel] = React.useState({past:[], future:[]});
  React.useEffect(()=>{ setHistRel({past:[], future:[]}); },[p1.cpf]);
  const setAjustesRel = (novo) => {
    setHistRel(h=>({past:[...h.past.slice(-49), ajustesRel], future:[]}));
    if(onAjustesChange) onAjustesChange(novo);
  };
  const desfazerRel = () => {
    if(!histRel.past.length) return;
    const anterior = histRel.past[histRel.past.length-1];
    setHistRel({past:histRel.past.slice(0,-1), future:[ajustesRel, ...histRel.future]});
    if(onAjustesChange) onAjustesChange(anterior);
  };
  const refazerRel = () => {
    if(!histRel.future.length) return;
    const proximo = histRel.future[0];
    setHistRel({past:[...histRel.past, ajustesRel], future:histRel.future.slice(1)});
    if(onAjustesChange) onAjustesChange(proximo);
  };
  const fpRel = fpRelatorio(p2, p3, p4State);
  const defasadasRel = secoesDefasadasRel(ajustesRel, fpRel);
  const _driveData = React.useMemo(()=>({
    id: Date.now(),
    data: new Date().toISOString(),
    paciente: p1.nome||"Sem nome",
    cpf: p1.cpf||"",
    telefone: p1.telefone||"",
    dataNasc: p1.dataNasc||"",
    responsavel: p1.responsavel||"",
    dataConsulta: p1.dataConsulta||new Date().toISOString().slice(0,10),
    valorTotal: parseFloat(p3.vb)||0,
    _p1:p1, _p2:p2, _p3:p3, _p4:p4State,
  }),[p1,p2,p3,p4State]);
  const {nome,cpf,telefone,email,dataNasc,idade,isMinor,respNome,respCpf,dataConsulta,responsavel} = p1;
  const {achadosDente={},obsTexto=""} = p2;
  const {vb,ds,dc,fc,bm,bp,bj,bi,ci,entrada=false,entradaTipo="pct",entradaVal="0",saldoTipo="parcelado",ct=false,bt=false,plano="dias14",quemPaga="comprador",boletoComDesconto=false} = p3;
  const dp = ds===-1?(parseFloat(dc)||0):ds;
  const vB = parseFloat(String(vb).replace(",","."))||0;
  const vF = dp>0 ? vB*(1-dp/100) : vB;
  // Entrada sempre sobre vB (valor base sem desconto) — desconto só aplica no pagamento total à vista
  const baseEntradaRel = entrada ? vB : vF;
  const entradaValor2=entrada?(entradaTipo==="pct"?baseEntradaRel*(parseFloat(entradaVal)||0)/100:(parseFloat(String(entradaVal).replace(",","."))||0)):0;
  const saldo2=entrada?Math.max(0,baseEntradaRel-entradaValor2):vF;
  const nb = parseInt(bp)||1, nic = parseInt(ci)||0;
  // Crédito sempre usa valor SEM desconto (PagBank não permite desconto no crédito)
  const baseCreditoSemDesc=(entrada&&entradaValor2>0&&saldoTipo==="parcelado")
    ?(entrada?Math.max(0,vB-(entrada?(entradaTipo==="pct"?vB*(parseFloat(entradaVal)||0)/100:(parseFloat(String(entradaVal).replace(",","."))||0)):0)):vB)
    :vB;
  const creditoBaseRel=(entrada&&entradaValor2>0&&saldoTipo==="parcelado")?baseCreditoSemDesc:vB;
  const tC = creditoBaseRel>0?[1,2,3,4,5,6,7,8,9,10,11,12].map(n=>{const r=calcCreditoPlano(creditoBaseRel,n,plano,quemPaga);return{n,...r};}):[];
  // Filtrar parcelas específicas
  const cpSelArr=(p3.cpSel||"").split(",").map(s=>parseInt(s.trim())).filter(n=>n>0);
  const bpSelArr=(p3.bpSel||"").split(",").map(s=>parseInt(s.trim())).filter(n=>n>0);
  const tCFilt=cpSelArr.length>0?tC.filter(r=>cpSelArr.includes(r.n)):tC;

  const defaultItensRel = PROC_BASE.map(p => ({id:p.id,ativo:false,valor:String(p.valorPadrao).replace(".",","),dentes:[],subtipos:{},regiao:p.id==="profilaxia"?"boca":p.id==="clareamento"?"boca":null,qtd:1}));
  const procsBaseRel = p4State?.procsBase || PROC_BASE.map(p => ({...p}));
  const p4Itens = (p4State?.itens || defaultItensRel).filter(it => it.ativo);
  const p4Custom = (p4State?.customProcs || []).filter(it => it.ativo);
  const temPlano = p4Itens.length > 0 || p4Custom.length > 0;
  const ordemRel = p4State?.ordemProcs || [];
  // Combinar e ordenar por ordemProcs
  const todosAtivosRel = [...p4Itens.map(it=>{const p=procsBaseRel.find(pp=>pp.id===it.id);return{...it,nome:p?p.nome:it.id,_proc:p};}), ...p4Custom.map(it=>({...it,_proc:null}))];
  const todosOrdenados = ordemRel.length > 0
    ? [...todosAtivosRel].sort((a,b)=>{const ia=ordemRel.indexOf(a.id);const ib=ordemRel.indexOf(b.id);if(ia===-1&&ib===-1)return 0;if(ia===-1)return 1;if(ib===-1)return -1;return ia-ib;})
    : todosAtivosRel;

  // Helper: describe dente set as regions instead of numbers


  const achadosList = p2.achados || ACHADOS_DEFAULT;
  const resumoAch = achadosList.map(a => ({
    id: a.id, lb: a.label, cor: a.cor,
    dentes: Object.entries(achadosDente).filter(([k,v])=>k!=="_geral"&&v&&v[a.id]).map(([d])=>parseInt(d)).sort((a,b)=>a-b),
    geral: achadosDente["_geral"]?.[a.id]||false
  })).filter(a=>a.dentes.length>0||a.geral);

  const fmt2 = v => "R$ "+(v||0).toLocaleString("pt-BR",{minimumFractionDigits:2,maximumFractionDigits:2});
  const dataFmt = d => d ? new Date(d+"T12:00:00").toLocaleDateString("pt-BR") : "—";

  const temDados = nome || cpf || responsavel;
  const temAval = resumoAch.length > 0 || obsTexto;
  const temOrc = fc.length > 0 && vB > 0;

  if (!temDados && !temAval && !temOrc) return (
    <div style={{maxWidth:640,margin:"0 auto",padding:"20px 16px 40px"}}>
      <div style={{padding:30,background:"#fff",border:"1px solid "+BORDER,borderRadius:4,textAlign:"center",color:"#9A8060",fontSize:13}}>
        Preencha os dados nas abas Paciente, Avaliação e Orçamento para gerar o relatório.
      </div>
    </div>
  );

  return (
    <div className="relatorio-outer" style={{maxWidth:680,margin:"0 auto",padding:"8px 16px 40px"}}>
      {!isPreview && editModeRelatorio && histRel.past.length>0 && (
        <div className="no-print" onClick={desfazerRel} style={{position:"fixed",bottom:120,right:16,zIndex:200,background:"rgba(44,24,16,0.92)",color:GOLD_LIGHT,borderRadius:20,padding:"7px 13px",fontSize:10,fontWeight:600,cursor:"pointer",boxShadow:"0 2px 8px rgba(0,0,0,0.3)",display:"flex",alignItems:"center",gap:5,border:"1px solid "+GOLD_DARK}}>↩ Desfazer</div>
      )}
      {!isPreview && defasadasRel.length>0 && (
        <div className="no-print" style={{marginBottom:12,padding:"12px 14px",background:"#FFF8E1",border:"1.5px solid #E0B84C",borderRadius:8,fontSize:12,color:"#5C4A2A",lineHeight:1.6}}>
          <div style={{fontWeight:700,color:"#7A5C00",marginBottom:4}}>⚠ Trecho editado à mão diferente do orçamento</div>
          <div style={{marginBottom:8}}>Depois da edição, os dados de origem mudaram. Os trechos abaixo não acompanham as mudanças e podem mostrar valores ou informações antigas.</div>
          {defasadasRel.map(id=>(
            <div key={id} style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap",padding:"6px 0",borderTop:"1px solid #F0DFA8"}}>
              <span style={{fontWeight:700,flex:1,minWidth:140}}>{NOMES_SECOES_REL[id]}</span>
              <div onClick={()=>{const base={...(ajustesRel.base||{})}; delete base[id]; setAjustesRel({...ajustesRel, textos:{...(ajustesRel.textos||{}), [id]:""}, base});}} style={{padding:"6px 12px",borderRadius:16,border:"1.5px solid #C62828",color:"#C62828",background:"#fff",fontSize:11,fontWeight:700,cursor:"pointer"}}>↺ Restaurar padrão</div>
              <div onClick={()=>setAjustesRel({...ajustesRel, base:{...(ajustesRel.base||{}), [id]:fpRel[id]}})} style={{padding:"6px 12px",borderRadius:16,border:"1.5px solid #7A5C00",color:"#7A5C00",background:"#fff",fontSize:11,fontWeight:700,cursor:"pointer"}}>Já revisei</div>
            </div>
          ))}
        </div>
      )}
      {!isPreview && (
        <div className="no-print" style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,marginBottom:10}}>
          <div style={{display:"flex",gap:6}}>
            {editModeRelatorio && <div onClick={desfazerRel} title="Desfazer a última alteração do relatório" style={{padding:"8px 14px",borderRadius:20,fontSize:12,fontWeight:700,border:"1.5px solid "+PURPLE_BORDER,color:PURPLE,background:"#fff",opacity:histRel.past.length?1:0.35,cursor:histRel.past.length?"pointer":"default"}}>↩ Desfazer</div>}
            {editModeRelatorio && <div onClick={refazerRel} title="Refazer" style={{padding:"8px 14px",borderRadius:20,fontSize:12,fontWeight:700,border:"1.5px solid "+PURPLE_BORDER,color:PURPLE,background:"#fff",opacity:histRel.future.length?1:0.35,cursor:histRel.future.length?"pointer":"default"}}>↪ Refazer</div>}
          </div>
          <div onClick={()=>setEditModeRelatorio(!editModeRelatorio)} style={{padding:"8px 16px",borderRadius:20,fontSize:12,fontWeight:700,cursor:"pointer",border:"1.5px solid "+PURPLE,background:editModeRelatorio?PURPLE:"#fff",color:editModeRelatorio?"#fff":PURPLE}}>{editModeRelatorio?"✓ Concluir edição":"✎ Editar relatório"}</div>
        </div>
      )}
      <div className="relatorio-container" style={{background:"#fff",border:"1px solid "+BORDER,borderRadius:4,display:"flex",flexDirection:"column",minHeight:"calc(100vh - 80px)"}}>

        {/* Cabeçalho */}
        <div className="rel-header" style={{position:"relative",overflow:"hidden",padding:"22px 28px 18px",borderBottom:"2px solid "+GOLD}}>
          <svg style={{position:"absolute",top:0,left:0,width:"100%",height:"100%",pointerEvents:"none"}} viewBox="0 0 680 80" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg">
            <polygon points="0,0 480,0 680,80 200,80" fill="#5B2D6E" opacity="0.06"/>
            <line x1="0" y1="0" x2="200" y2="80" stroke="#5B2D6E" strokeWidth="2.5" opacity="0.30"/>
            <line x1="480" y1="0" x2="680" y2="80" stroke="#5B2D6E" strokeWidth="2.5" opacity="0.30"/>
            <polygon points="80,0 560,0 680,48 200,48" fill="#B8962E" opacity="0.05"/>
            <line x1="80" y1="0" x2="200" y2="48" stroke="#B8962E" strokeWidth="1.8" opacity="0.25"/>
            <line x1="560" y1="0" x2="680" y2="48" stroke="#B8962E" strokeWidth="1.8" opacity="0.25"/>
          </svg>
          <div style={{position:"relative",zIndex:1,display:"flex",alignItems:"center",justifyContent:"space-between"}}>
            <div style={{display:"flex",alignItems:"center",gap:14}}>
              <LogoIntegra cor="roxo" altura={52}/>
              <DesdeManuscrito cor={GOLD} tamanho={20} style={{marginLeft:6,alignSelf:"flex-end"}}/>
            </div>
          </div>
        </div>

        <div className="rel-content" style={{padding:"22px 24px",flex:1,display:"flex",flexDirection:"column"}}>

          {/* Dados do Paciente — compacto com assinatura lateral */}
          {temDados && <>
            <div className="rel-section-title" style={{display:"flex",alignItems:"center",gap:10,marginBottom:10}}>
              <span style={{fontSize:11,letterSpacing:2.5,textTransform:"uppercase",color:PURPLE,fontWeight:700}}>Dados do Paciente</span>
              <div style={{flex:1,height:1,background:BORDER}}/>
            </div>
            <div style={{display:"flex",gap:16,alignItems:"flex-start",marginBottom:6}}>
              <div style={{flex:1,minWidth:0}}>
                <div style={{fontSize:20,fontWeight:800,color:"#2A1538",lineHeight:1.15,marginBottom:5,wordBreak:"break-word"}}>{nome||"—"}</div>
                <div style={{display:"grid",gridTemplateColumns:"repeat(3, 1fr)",columnGap:28,rowGap:4,fontSize:10.5,color:"#5C4A2A"}}>
                  <span><span style={{color:GOLD_DARK,fontWeight:700}}>CPF</span> {cpf||"—"}</span>
                  <span><span style={{color:GOLD_DARK,fontWeight:700}}>Tel</span> {telefone||"—"}</span>
                  <span><span style={{color:GOLD_DARK,fontWeight:700}}>Nasc.</span> {dataNasc?dataFmt(dataNasc)+(idade?" ("+idade+")":""):"—"}</span>
                  <span style={{gridColumn:"span 2"}}><span style={{color:GOLD_DARK,fontWeight:700}}>E-mail</span> {email||"—"}</span>
                  <span><span style={{color:GOLD_DARK,fontWeight:700}}>Consulta</span> {dataFmt(dataConsulta)}</span>
                  <span style={{gridColumn:"span 3"}}><span style={{color:GOLD_DARK,fontWeight:700}}>Resp. clínico</span> {responsavel||"—"}</span>
                </div>
                {isMinor && respNome && (
                  <div style={{fontSize:10.5,color:"#5C4A2A",marginTop:3}}>
                    <span style={{color:PURPLE,fontWeight:700}}>Responsável legal</span> {respNome}{respCpf?" · CPF "+respCpf:""}
                  </div>
                )}
              </div>
              {p1.assinatura && (
                <div style={{flexShrink:0,display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"flex-start",paddingLeft:16,borderLeft:"1px solid "+BORDER}}>
                  <span style={{fontSize:9,letterSpacing:1,textTransform:"uppercase",color:PURPLE,fontWeight:600,marginBottom:4}}>{isMinor&&respNome?"Assinatura do responsável":"Assinatura do paciente"}</span>
                  {isMinor&&respNome&&<div style={{fontSize:11,fontWeight:600,color:"#5C4A2A",marginBottom:4}}>{respNome}</div>}
                  {!isMinor&&<div style={{fontSize:11,fontWeight:600,color:"#5C4A2A",marginBottom:4}}>{nome}</div>}
                  <div style={{border:"1px solid "+BORDER,borderRadius:4,padding:4,background:"#fff"}}>
                    <img src={p1.assinatura} alt="Assinatura" style={{maxWidth:160,maxHeight:55,display:"block"}}/>
                  </div>
                </div>
              )}
            </div>
            {p1.anamnese && (
              <div className="rel-card" style={{marginTop:10}}>
                <div style={{fontSize:9,letterSpacing:1,textTransform:"uppercase",color:GOLD_DARK,fontWeight:700,marginBottom:5}}>Anamnese</div>
                <AnamneseCompacta anamnese={p1.anamnese}/>
              </div>
            )}
          </>}

          {/* Avaliação Clínica */}
          {temAval && <SecaoEditavel id="avaliacao" fpAtual={fpRel.avaliacao} titulo="Avaliação Clínica" ordem={ajustesRel.ordem} ajustes={ajustesRel} setAjustes={setAjustesRel} editMode={editModeRelatorio}>
            <div className="rel-section-title" style={{display:"flex",alignItems:"center",gap:10,marginBottom:14,marginTop:20}}>
              <span style={{fontSize:11,letterSpacing:2.5,textTransform:"uppercase",color:PURPLE,fontWeight:700}}>Avaliação Clínica</span>
              <div style={{flex:1,height:1,background:BORDER}}/>
            </div>
            {resumoAch.length>0 && <div style={{display:"flex",flexDirection:"column",gap:4,marginBottom:12}}>
              {resumoAch.map(a=>(
                <div key={a.id} style={{display:"flex",alignItems:"stretch",border:"1px solid "+BORDER,borderRadius:3,overflow:"hidden"}}>
                  <div style={{width:3,background:PURPLE,flexShrink:0}}/>
                  <div style={{flex:1,padding:"10px 14px",display:"flex",justifyContent:"space-between",alignItems:"center"}}>
                    <div>
                      <span style={{fontSize:13,fontWeight:600,color:"#5C4A2A"}}>{a.lb}</span>
                      {(p2.obsAchados||{})[a.id]&&<div style={{fontSize:11,color:"#7A6020",fontStyle:"italic",marginTop:2}}>{(p2.obsAchados||{})[a.id]}</div>}
                    </div>
                    <div style={{fontSize:11,color:"#9A8060",textAlign:"right",whiteSpace:"pre-line",maxWidth:"50%"}}>{a.dentes.length>0?descreverRegiao(a.dentes,true):""}</div>
                  </div>
                </div>
              ))}
            </div>}
            {obsTexto && <div style={{padding:"12px 14px",background:CREAM,border:"1px solid "+BORDER,borderRadius:3,fontSize:13,color:"#5C4A2A",lineHeight:1.7}}>
              <div style={{fontSize:10,letterSpacing:1.5,textTransform:"uppercase",color:PURPLE,fontWeight:600,marginBottom:6}}>Informações Clínicas</div>
              {obsTexto}
            </div>}
          </SecaoEditavel>}

          {/* Plano de Tratamento */}
          {/* Plano de Tratamento */}
          {temPlano && <SecaoEditavel id="plano" fpAtual={fpRel.plano} titulo="Plano de Tratamento" ordem={ajustesRel.ordem} ajustes={ajustesRel} setAjustes={setAjustesRel} editMode={editModeRelatorio}>
            <div className="rel-section-title" style={{display:"flex",alignItems:"center",gap:10,marginBottom:14,marginTop:20}}>
              <span style={{fontSize:11,letterSpacing:2.5,textTransform:"uppercase",color:PURPLE,fontWeight:700}}>Plano de Tratamento</span>
              <div style={{flex:1,height:1,background:BORDER}}/>
            </div>
            <div style={{display:"flex",flexDirection:"column",gap:0}}>
              {todosOrdenados.map((it,idxPlano) => {
                const proc = it._proc || procsBaseRel.find(p=>p.id===it.id) || PROC_BASE.find(p=>p.id===it.id);
                const v = parseMoeda(it.valor);
                const desc = proc?.subtipos
                  ? Object.keys(it.subtipos||{}).map(id=>proc.subtipos.find(s=>s.id===id)?.label).filter(Boolean).join(" + ")||""
                  : (proc?.modo||it.modo)==="dente"?(it.dentes?.length>0?it.dentes.sort((a,b)=>a-b).map(n=>nomeDente(n)).join("\n"):"")
                  : (it.modo==="livre"?"":"");
                return (<div key={it.id} className="rel-card" style={{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"8px 0",borderBottom:idxPlano<todosOrdenados.length-1?"1px solid "+BORDER:"none"}}>
                  <div>
                    <div style={{fontSize:13,fontWeight:600,color:"#5C4A2A"}}>{it.nome}</div>
                    {desc&&<div style={{fontSize:11,color:"#9A8060",marginTop:1,whiteSpace:"pre-line"}}>{desc}</div>}
                    {it.obs&&<div style={{fontSize:11,color:"#7A6020",fontStyle:"italic",marginTop:2}}>{it.obs}</div>}
                    {(it.subtopicos||[]).length>0&&<div style={{marginTop:4,paddingLeft:8,borderLeft:"2px solid "+BORDER}}>
                      {(it.subtopicos||[]).map((st,si)=>st.trim()&&<div key={si} style={{fontSize:11,color:"#5C4A2A",marginTop:2}}>{si+1}. {st}</div>)}
                    </div>}
                  </div>
                </div>);
              })}
            </div>
          </SecaoEditavel>}

          {/* Proposta de Investimento (Propostas individuais + Proposta Financeira) */}
          <SecaoEditavel id="proposta" fpAtual={fpRel.proposta} titulo="Proposta de Investimento" ordem={ajustesRel.ordem} ajustes={ajustesRel} setAjustes={setAjustesRel} editMode={editModeRelatorio}>
          {/* Propostas individuais por procedimento */}
          {(()=>{
            const itensSep0 = [...(p4State?.itens||[]).filter(it=>it.ativo&&it.proposta),...(p4State?.customProcs||[]).filter(it=>it.ativo&&it.proposta)];
            const itensSep = ordemRel.length>0?[...itensSep0].sort((a,b)=>{const ia=ordemRel.indexOf(a.id);const ib=ordemRel.indexOf(b.id);if(ia===-1&&ib===-1)return 0;if(ia===-1)return 1;if(ib===-1)return -1;return ia-ib;}):itensSep0;
            if(!itensSep.length) return null;
            const totalAtivosRel = ((p4State?.itens||[]).filter(i=>i.ativo).length) + ((p4State?.customProcs||[]).filter(i=>i.ativo).length);
            if((p3.modoRel||"soma")!=="separado"&&(p3.modoRel||"soma")!=="ambos"&&totalAtivosRel>1) return null;
            return(
              <div style={{marginTop:16}}>
                <div className="rel-section-title" style={{display:"flex",alignItems:"center",gap:10,marginBottom:12}}>
                  <span style={{fontSize:11,letterSpacing:2.5,textTransform:"uppercase",color:PURPLE,fontWeight:700}}>Propostas</span>
                  <div style={{flex:1,height:1,background:BORDER}}/>
                </div>
                {itensSep.map((it,idx)=>{
                  const proc=(p4State?.procsBase||PROC_BASE).find(p=>p.id===it.id)||{nome:it.nome||it.id};
                  const prop=it.proposta;
                  const vb2=parseFloat(String(prop.vb||0).replace(",","."))||0;
                  const dp2=prop.ds===-1?(parseFloat(prop.dc)||0):(prop.ds||0);
                  const vf2=dp2>0?vb2*(1-dp2/100):vb2;
                  // Entrada individual
                  const propEntrada=prop.entrada||false;
                  const propEntradaTipo=prop.entradaTipo||"pct";
                  const propEntradaValCalc=parseFloat(String(prop.entradaVal||"0").replace(",","."))||0;
                  const propBaseEntrada=propEntrada?vb2:vf2;
                  const propEntradaValor=propEntrada?(propEntradaTipo==="pct"?propBaseEntrada*propEntradaValCalc/100:propEntradaValCalc):0;
                  const propSaldo=propEntrada?Math.max(0,propBaseEntrada-propEntradaValor):vf2;
                  const nomes2={pix:"PIX",dinheiro:"Dinheiro",credito:"Cartão de crédito",boleto:"Boleto parcelado"};
                  return(
                    (()=>{
                      // Calcular parcelas do cartão para esta proposta
                      const propPlano = prop.plano||"hora";
                      const propQuem = prop.quemPaga||"comprador";
                      const propCi = parseInt(prop.ci||"0");
                      const propCp = prop.cp ? parseInt(prop.cp) : null;
                      const creditoBaseRel=(propEntrada&&propEntradaValor>0&&(prop.saldoTipo||"parcelado")==="parcelado")?propSaldo:vb2;
                      const tCprop = (prop.fc&&prop.fc.includes("credito"))
                        ? [1,2,3,4,5,6,7,8,9,10,11,12].map(n=>{const r=calcCreditoPlano(creditoBaseRel,n,propPlano,propQuem);return{n,...r};})
                        : [];
                      const tCfilt0 = propCp ? tCprop.filter(r=>r.n===1||r.n<=propCp) : tCprop;
                      const propCpSelArr=(prop.cpSel||"").split(",").map(s=>parseInt(s.trim())).filter(n=>n>0);
                      const tCfilt = propCpSelArr.length>0?tCfilt0.filter(r=>propCpSelArr.includes(r.n)):tCfilt0;
                      const propCt=prop.ct===true;
                      // Boleto
                      const propBp = parseInt(prop.bp||"6");
                      const propBj = prop.bj||"sem_juros";
                      const propBi = parseInt(prop.bi||"3");
                      const bBaseR=(propEntrada&&propEntradaValor>0&&(prop.saldoTipo||"parcelado")==="parcelado")?propSaldo:(prop.boletoComDesconto?vf2:vb2);
                      const boletoLs = prop.fc&&prop.fc.includes("boleto")&&(prop.bm||"avista")==="parcelado"
                        ? Array.from({length:propBp},(_,i)=>{
                            const n=i+1,nl=propBj==="sem_juros"?propBp:propBj==="com_juros"?0:propBi;
                            const sj=n<=nl,pc=propBj==="combinado"?Math.max(0,n-nl):sj?0:n;
                            const t=sj?bBaseR:bBaseR*(1+0.012*pc);
                            return{n,p:t/n,sj,t};
                          })
                        : [];
                      // Filtrar parcelas específicas da proposta individual
                      const propBpSelArr=(prop.bpSel||"").split(",").map(s=>parseInt(s.trim())).filter(n=>n>0);
                      const boletoLsFilt=propBpSelArr.length>0?boletoLs.filter(l=>propBpSelArr.includes(l.n)):boletoLs;
                      const propBt=prop.bt===true;
                      return(
                        <div key={idx} style={{marginBottom:10,border:"1px solid "+BORDER,borderRadius:3,overflow:"hidden"}}>
                          <div style={{padding:"8px 14px",background:"#F5F2EC",borderBottom:"1px solid "+BORDER,display:"flex",justifyContent:"space-between",alignItems:"center"}}>
                            <span style={{fontSize:13,fontWeight:600,color:"#5C4A2A"}}>{idx+1}. {proc.nome}</span>
                            {!propEntrada&&<span style={{fontSize:12,color:GOLD_DARK}}>{dp2>0?fmt2(vb2)+" → ":""}{fmt2(vf2)}{dp2>0?" ("+dp2+"% desc.)":""}</span>}
                          </div>
                          {/* Entrada individual */}
                          {propEntrada&&propEntradaValor>0&&(
                            <div style={{padding:"6px 14px",fontSize:11,color:GOLD_DARK,borderBottom:"1px solid "+BORDER,background:GOLD_PALE}}>
                              <div style={{display:"flex",justifyContent:"space-between"}}><span style={{fontWeight:700}}>Entrada</span><span style={{fontWeight:700}}>{fmt2(propEntradaValor)}{propEntradaTipo==="pct"?" ("+prop.entradaVal+"%)":""}</span></div>
                              <div style={{display:"flex",justifyContent:"space-between",marginTop:2,color:"#9A8060"}}><span>Valor remanescente</span><span>{fmt2(propSaldo)}</span></div>
                            </div>
                          )}
                          {/* À vista / PIX */}
                          {prop.fc&&(prop.fc.includes("pix")||prop.fc.includes("dinheiro"))&&(
                            <div style={{padding:"6px 14px",fontSize:11,color:"#5C4A2A",borderBottom:tCfilt.length||boletoLsFilt.length?"1px solid "+BORDER:"none"}}>
                              {[prop.fc.includes("pix")&&"PIX",prop.fc.includes("dinheiro")&&"Dinheiro"].filter(Boolean).join(" · ")} — {fmt2(propEntrada&&propEntradaValor>0?propSaldo:vf2)}
                            </div>
                          )}
                          {/* Cartão */}
                          {tCfilt.length>0&&(
                            <div style={{borderBottom:boletoLsFilt.length?"1px solid "+BORDER:"none"}}>
                              <div style={{padding:"6px 14px 4px",fontSize:11,fontWeight:700,color:"#5C4A2A",letterSpacing:0.5}}>Cartão de crédito{propCi>0&&<span style={{fontWeight:400,color:"#9A8060",marginLeft:4}}>até {propCi}x sem juros</span>}</div>
                              {(()=>{
                                const meio=Math.ceil(tCfilt.length/2);
                                const col1=tCfilt.slice(0,meio),col2=tCfilt.slice(meio);
                                const rr=(r,i,last)=>{const sj=r.n>1&&r.n<=propCi,p=sj?vf2/r.n:r.parcela,t=sj?vf2:r.total;return(<div key={r.n} style={{display:"flex",gap:6,padding:"4px 14px",background:i%2===0?"#fff":CREAM,borderBottom:last?"none":"1px solid "+BORDER}}><span style={{fontSize:11,fontWeight:700,color:"#5C4A2A",minWidth:28}}>{r.n===1?"Àvista":r.n+"x"}</span><span style={{fontSize:11,color:GOLD_DARK,fontWeight:600,flex:1}}>{r.n===1?fmt2(vb2):fmt2(p)}</span>{propCt&&<span style={{fontSize:10,color:sj&&r.n>1?GOLD_DARK:"#9A8060"}}>{r.n===1?"":sj?"s/j":"tot "+fmt2(t)}</span>}</div>);};
                                return(<div style={{display:"grid",gridTemplateColumns:"1fr 1fr",borderTop:"1px solid "+BORDER}}><div style={{borderRight:"1px solid "+BORDER}}>{col1.map((r,i)=>rr(r,i,i===col1.length-1))}</div><div>{col2.map((r,i)=>rr(r,i,i===col2.length-1))}</div></div>);
                              })()}
                            </div>
                          )}
                          {/* Boleto */}
                          {boletoLsFilt.length>0&&(
                            <div>
                              <div style={{padding:"6px 14px 4px",fontSize:11,fontWeight:700,color:"#5C4A2A"}}>Boleto parcelado</div>
                              {(()=>{
                                const meio=Math.ceil(boletoLsFilt.length/2);
                                const col1=boletoLsFilt.slice(0,meio),col2=boletoLsFilt.slice(meio);
                                const rb=(l,i,last)=>(<div key={l.n} style={{display:"flex",gap:6,padding:"4px 14px",background:i%2===0?"#fff":CREAM,borderBottom:last?"none":"1px solid "+BORDER}}><span style={{fontSize:11,fontWeight:700,color:"#5C4A2A",minWidth:28}}>{l.n+"x"}</span><span style={{fontSize:11,color:GOLD_DARK,fontWeight:600,flex:1}}>{fmt2(l.p)}</span>{propBt&&<span style={{fontSize:10,color:l.sj?GOLD_DARK:"#9A8060"}}>{l.sj?"s/j":"tot "+fmt2(l.t)}</span>}</div>);
                                return(<div style={{display:"grid",gridTemplateColumns:"1fr 1fr",borderTop:"1px solid "+BORDER}}><div style={{borderRight:"1px solid "+BORDER}}>{col1.map((l,i)=>rb(l,i,i===col1.length-1))}</div><div>{col2.map((l,i)=>rb(l,i,i===col2.length-1))}</div></div>);
                              })()}
                            </div>
                          )}
                          {prop.obs&&<div style={{padding:"5px 14px 8px",fontSize:11,color:"#9A8060",fontStyle:"italic"}}>{prop.obs}</div>}
                        </div>
                      );
                    })()
                  );
                })}
              </div>
            );
          })()}

          {/* Proposta Financeira */}
          {temOrc && (()=>{
            const cpSel = p3.cp ? parseInt(p3.cp) : null;
            const tCFiltrado = cpSelArr.length>0 ? tC.filter(r=>cpSelArr.includes(r.n)) : (cpSel ? tC.filter(r=>r.n===1||r.n<=cpSel) : tC);

            // Verificar quais alternativas existem
            const formasAv = ["pix","dinheiro","debito"].filter(id=>fc.includes(id));
            const bolAv = fc.includes("boleto") && bm==="avista";
            const temAVista = formasAv.length > 0 || bolAv;
            const temParcelado = fc.includes("credito") || (fc.includes("boleto") && bm==="parcelado");
            const duasAlternativas = temAVista && temParcelado;
            const nomes = {pix:"PIX", dinheiro:"Dinheiro", debito:"Cartão de débito", boleto:"Boleto"};
            const ordemInvertida = p3.ordemAlternativas==="invertido";
            const numAVista = ordemInvertida?"2":"1", numParcelado = ordemInvertida?"1":"2";

            const LabelAlternativa = ({num, titulo}) => (
              <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:14}}>
                {duasAlternativas&&<div style={{width:22,height:22,borderRadius:"50%",background:PURPLE,color:"#fff",fontSize:11,fontWeight:700,display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0}}>{num}</div>}
                <span style={{fontSize:11,fontWeight:700,color:"#5C4A2A",letterSpacing:1,textTransform:"uppercase"}}>{titulo}</span>
                <div style={{flex:1,height:1,background:BORDER}}/>
              </div>
            );

            return (<>
            {((p3.modoRel||"soma")==="soma"||(p3.modoRel||"soma")==="ambos")&&<>
            <div className="rel-section-title" style={{display:"flex",alignItems:"center",gap:10,marginBottom:14,marginTop:20}}>
              <span style={{fontSize:11,letterSpacing:2.5,textTransform:"uppercase",color:PURPLE,fontWeight:700}}>Proposta de Investimento</span>
              <div style={{flex:1,height:1,background:BORDER}}/>
              {duasAlternativas && onOrdemAlternativasChange && (
                <div className="no-print" onClick={()=>onOrdemAlternativasChange(ordemInvertida?"normal":"invertido")} style={{fontSize:9,fontWeight:700,color:PURPLE,cursor:"pointer",padding:"3px 8px",border:"1px dashed "+PURPLE,borderRadius:20,whiteSpace:"nowrap"}}>⇅ Inverter ordem</div>
              )}
            </div>

            <div style={{display:"flex",flexDirection:"column"}}>
            {/* ALTERNATIVA — À vista com valor e desconto incorporados */}
            {temAVista && (()=>{
              const lb = [...formasAv,...(bolAv?["boleto"]:[])].map(id=>nomes[id]).join(" · ");
              return(
                <div style={{marginBottom:14,order:ordemInvertida?2:1}}>
                  <LabelAlternativa num={numAVista} titulo="Pagamento à vista"/>
                  <div style={{padding:"12px 14px",background:GOLD_PALE,border:"1px solid "+GOLD,borderRadius:3}}>
                    <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",flexWrap:"wrap",gap:8}}>
                      <div style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap"}}>
                        <span style={{fontSize:14,color:GOLD_DARK}}>{dp>0?fmt2(vB)+" → ":""}{fmt2(vF)}</span>
                        {dp>0&&<span style={{fontSize:11,color:"#9A8060"}}>({dp}% de desconto)</span>}
                      </div>
                      {lb&&<span style={{fontSize:12,color:GOLD_DARK,flexShrink:0}}>{lb}</span>}
                    </div>
                    {fc.includes("debito")&&<div style={{fontSize:10,color:"#9A8060",marginTop:3}}>Taxa 1,99% PagBank no débito</div>}
                  </div>
                </div>
              );
            })()}

            {/* ALTERNATIVA — Parcelado */}
            {temParcelado && (()=>{
              return(
                <div style={{marginBottom:8,order:ordemInvertida?1:2}}>
                  <LabelAlternativa num={numParcelado} titulo={entrada&&entradaValor2>0?"Com entrada e parcelamento":"Parcelamento"}/>

                  {/* Entrada */}
                  {entrada && entradaValor2>0 && (
                    <div style={{padding:"10px 14px",background:"#fff",border:"1px solid "+BORDER,borderRadius:3,marginBottom:8}}>
                      <div style={{display:"flex",justifyContent:"space-between",fontSize:13,marginBottom:3}}>
                        <span style={{color:GOLD_DARK,fontWeight:600}}>Entrada</span>
                        <span style={{color:GOLD_DARK,fontWeight:700}}>{fmt2(entradaValor2)}{entradaTipo==="pct"?" ("+entradaVal+"%)":""}</span>
                      </div>
                      <div style={{display:"flex",justifyContent:"space-between",fontSize:11}}>
                        <span style={{color:"#9A8060"}}>{saldoTipo==="entrega"?"Saldo na entrega":"Saldo a parcelar"}</span>
                        <span style={{color:"#5C4A2A",fontWeight:600}}>{fmt2(saldo2)}</span>
                      </div>
                    </div>
                  )}

                  <div style={{display:"flex",flexDirection:"column",gap:8}}>
                    {/* Cartão de crédito */}
                    {fc.includes("credito")&&<div style={{border:"1px solid "+BORDER,borderRadius:3,overflow:"hidden"}}>
                      <div style={{borderLeft:"3px solid "+GOLD}}>
                        <div style={{padding:"10px 14px 8px",borderBottom:"1px solid "+BORDER,display:"flex",alignItems:"center",gap:8,background:"#fff"}}>
                          <span style={{fontSize:13,fontWeight:700,color:"#5C4A2A"}}>Cartão de crédito</span>
                          {nic>0&&<span style={{fontSize:10,color:GOLD_DARK,background:GOLD_PALE,padding:"2px 6px",borderRadius:8}}>até {nic}x sem juros</span>}
                        </div>
                        {(()=>{
                          const meio=Math.ceil(tCFiltrado.length/2);
                          const col1=tCFiltrado.slice(0,meio), col2=tCFiltrado.slice(meio);
                          const rr=(r,i,last)=>{const sj=r.n>1&&r.n<=nic,p=sj?creditoBaseRel/r.n:r.parcela,t=sj?creditoBaseRel:r.total;return(<div key={r.n} style={{display:"flex",alignItems:"center",gap:6,padding:"5px 10px",background:i%2===0?"#fff":CREAM,borderBottom:last?"none":"1px solid "+BORDER}}><span style={{fontSize:11,fontWeight:700,color:"#5C4A2A",minWidth:28}}>{r.n===1?"Àvista":r.n+"x"}</span><span style={{fontSize:11,color:GOLD_DARK,fontWeight:600,flex:1}}>{r.n===1?fmt2(creditoBaseRel):fmt2(p)}</span>{ct&&<span style={{fontSize:10,color:sj&&r.n>1?GOLD_DARK:"#9A8060"}}>{r.n===1?"":sj?"s/j":"tot "+fmt2(t)}</span>}</div>);};
                          return(<div style={{display:"grid",gridTemplateColumns:"1fr 1fr",borderTop:"1px solid "+BORDER}}><div style={{borderRight:"1px solid "+BORDER}}>{col1.map((r,i)=>rr(r,i,i===col1.length-1))}</div><div>{col2.map((r,i)=>rr(r,i,i===col2.length-1))}</div></div>);
                        })()}
      
                      </div>
                    </div>}

                    {/* Boleto parcelado */}
                    {fc.includes("boleto")&&bm==="parcelado"&&(()=>{
                      const nl=bj==="sem_juros"?nb:bj==="com_juros"?0:parseInt(bi)||0;
                      const bBase=(entrada&&entradaValor2>0&&(p3.saldoTipo||"parcelado")==="parcelado")?saldo2:(boletoComDesconto?vF:vB);
                      const ls=Array.from({length:nb},(_,i)=>{
                        const n=i+1,sj=n<=nl,pc=bj==="combinado"?Math.max(0,n-nl):sj?0:n;
                        const t=sj?bBase:bBase*(1+0.012*pc);
                        return{n,p:t/n,sj,t};
                      });
                      const lsFilt=bpSelArr.length>0?ls.filter(l=>bpSelArr.includes(l.n)):ls;
                      return(<div style={{border:"1px solid "+BORDER,borderRadius:3,overflow:"hidden"}}>
                        <div style={{borderLeft:"3px solid "+GOLD}}>
                          <div style={{padding:"10px 14px 8px",borderBottom:"1px solid "+BORDER,background:"#fff"}}>
                            <span style={{fontSize:13,fontWeight:700,color:"#5C4A2A"}}>Boleto parcelado</span>
                          </div>
                          {(()=>{
                            const meio=Math.ceil(lsFilt.length/2);
                            const col1=lsFilt.slice(0,meio),col2=lsFilt.slice(meio);
                            const rb=(l,i,last)=>(<div key={l.n} style={{display:"flex",alignItems:"center",gap:6,padding:"5px 10px",background:i%2===0?"#fff":CREAM,borderBottom:last?"none":"1px solid "+BORDER}}><span style={{fontSize:11,fontWeight:700,color:"#5C4A2A",minWidth:28}}>{l.n+"x"}</span><span style={{fontSize:11,color:GOLD_DARK,fontWeight:600,flex:1}}>{fmt2(l.p)}</span>{bt&&<span style={{fontSize:10,color:l.sj||bj==="sem_juros"?GOLD_DARK:"#9A8060"}}>{l.sj||bj==="sem_juros"?"s/j":"tot "+fmt2(l.t)}</span>}</div>);
                            return(<div style={{display:"grid",gridTemplateColumns:"1fr 1fr",borderTop:"1px solid "+BORDER}}><div style={{borderRight:"1px solid "+BORDER}}>{col1.map((l,i)=>rb(l,i,i===col1.length-1))}</div><div>{col2.map((l,i)=>rb(l,i,i===col2.length-1))}</div></div>);
                          })()}
                        </div>
                      </div>);
                    })()}
                  </div>
                </div>
              );
            })()}
            </div>
          </>}
          </>);})()}
          </SecaoEditavel>

        </div>
          {/* Rodapé */}
          <div className="rel-footer" style={{borderTop:"2px solid "+GOLD,marginTop:"auto",padding:"10px 24px 14px",display:"flex",alignItems:"center",gap:14,justifyContent:"center"}}>
            <div style={{flexShrink:0}}>
              <svg width="44" height="44" viewBox="0 0 25 25" xmlns="http://www.w3.org/2000/svg" style={{border:"2px solid "+GOLD_PALE,borderRadius:3,padding:2,background:"#fff"}}><rect x="0" y="0" width="1" height="1" fill="#5C4A2A"/><rect x="1" y="0" width="1" height="1" fill="#5C4A2A"/><rect x="2" y="0" width="1" height="1" fill="#5C4A2A"/><rect x="3" y="0" width="1" height="1" fill="#5C4A2A"/><rect x="4" y="0" width="1" height="1" fill="#5C4A2A"/><rect x="5" y="0" width="1" height="1" fill="#5C4A2A"/><rect x="6" y="0" width="1" height="1" fill="#5C4A2A"/><rect x="11" y="0" width="1" height="1" fill="#5C4A2A"/><rect x="12" y="0" width="1" height="1" fill="#5C4A2A"/><rect x="16" y="0" width="1" height="1" fill="#5C4A2A"/><rect x="18" y="0" width="1" height="1" fill="#5C4A2A"/><rect x="19" y="0" width="1" height="1" fill="#5C4A2A"/><rect x="20" y="0" width="1" height="1" fill="#5C4A2A"/><rect x="21" y="0" width="1" height="1" fill="#5C4A2A"/><rect x="22" y="0" width="1" height="1" fill="#5C4A2A"/><rect x="23" y="0" width="1" height="1" fill="#5C4A2A"/><rect x="24" y="0" width="1" height="1" fill="#5C4A2A"/><rect x="0" y="1" width="1" height="1" fill="#5C4A2A"/><rect x="6" y="1" width="1" height="1" fill="#5C4A2A"/><rect x="9" y="1" width="1" height="1" fill="#5C4A2A"/><rect x="10" y="1" width="1" height="1" fill="#5C4A2A"/><rect x="18" y="1" width="1" height="1" fill="#5C4A2A"/><rect x="24" y="1" width="1" height="1" fill="#5C4A2A"/><rect x="0" y="2" width="1" height="1" fill="#5C4A2A"/><rect x="2" y="2" width="1" height="1" fill="#5C4A2A"/><rect x="3" y="2" width="1" height="1" fill="#5C4A2A"/><rect x="4" y="2" width="1" height="1" fill="#5C4A2A"/><rect x="6" y="2" width="1" height="1" fill="#5C4A2A"/><rect x="12" y="2" width="1" height="1" fill="#5C4A2A"/><rect x="15" y="2" width="1" height="1" fill="#5C4A2A"/><rect x="16" y="2" width="1" height="1" fill="#5C4A2A"/><rect x="18" y="2" width="1" height="1" fill="#5C4A2A"/><rect x="20" y="2" width="1" height="1" fill="#5C4A2A"/><rect x="21" y="2" width="1" height="1" fill="#5C4A2A"/><rect x="22" y="2" width="1" height="1" fill="#5C4A2A"/><rect x="24" y="2" width="1" height="1" fill="#5C4A2A"/><rect x="0" y="3" width="1" height="1" fill="#5C4A2A"/><rect x="2" y="3" width="1" height="1" fill="#5C4A2A"/><rect x="3" y="3" width="1" height="1" fill="#5C4A2A"/><rect x="4" y="3" width="1" height="1" fill="#5C4A2A"/><rect x="6" y="3" width="1" height="1" fill="#5C4A2A"/><rect x="8" y="3" width="1" height="1" fill="#5C4A2A"/><rect x="12" y="3" width="1" height="1" fill="#5C4A2A"/><rect x="13" y="3" width="1" height="1" fill="#5C4A2A"/><rect x="14" y="3" width="1" height="1" fill="#5C4A2A"/><rect x="18" y="3" width="1" height="1" fill="#5C4A2A"/><rect x="20" y="3" width="1" height="1" fill="#5C4A2A"/><rect x="21" y="3" width="1" height="1" fill="#5C4A2A"/><rect x="22" y="3" width="1" height="1" fill="#5C4A2A"/><rect x="24" y="3" width="1" height="1" fill="#5C4A2A"/><rect x="0" y="4" width="1" height="1" fill="#5C4A2A"/><rect x="2" y="4" width="1" height="1" fill="#5C4A2A"/><rect x="3" y="4" width="1" height="1" fill="#5C4A2A"/><rect x="4" y="4" width="1" height="1" fill="#5C4A2A"/><rect x="6" y="4" width="1" height="1" fill="#5C4A2A"/><rect x="8" y="4" width="1" height="1" fill="#5C4A2A"/><rect x="9" y="4" width="1" height="1" fill="#5C4A2A"/><rect x="13" y="4" width="1" height="1" fill="#5C4A2A"/><rect x="14" y="4" width="1" height="1" fill="#5C4A2A"/><rect x="18" y="4" width="1" height="1" fill="#5C4A2A"/><rect x="20" y="4" width="1" height="1" fill="#5C4A2A"/><rect x="21" y="4" width="1" height="1" fill="#5C4A2A"/><rect x="22" y="4" width="1" height="1" fill="#5C4A2A"/><rect x="24" y="4" width="1" height="1" fill="#5C4A2A"/><rect x="0" y="5" width="1" height="1" fill="#5C4A2A"/><rect x="6" y="5" width="1" height="1" fill="#5C4A2A"/><rect x="11" y="5" width="1" height="1" fill="#5C4A2A"/><rect x="12" y="5" width="1" height="1" fill="#5C4A2A"/><rect x="16" y="5" width="1" height="1" fill="#5C4A2A"/><rect x="18" y="5" width="1" height="1" fill="#5C4A2A"/><rect x="24" y="5" width="1" height="1" fill="#5C4A2A"/><rect x="0" y="6" width="1" height="1" fill="#5C4A2A"/><rect x="1" y="6" width="1" height="1" fill="#5C4A2A"/><rect x="2" y="6" width="1" height="1" fill="#5C4A2A"/><rect x="3" y="6" width="1" height="1" fill="#5C4A2A"/><rect x="4" y="6" width="1" height="1" fill="#5C4A2A"/><rect x="5" y="6" width="1" height="1" fill="#5C4A2A"/><rect x="6" y="6" width="1" height="1" fill="#5C4A2A"/><rect x="8" y="6" width="1" height="1" fill="#5C4A2A"/><rect x="10" y="6" width="1" height="1" fill="#5C4A2A"/><rect x="12" y="6" width="1" height="1" fill="#5C4A2A"/><rect x="14" y="6" width="1" height="1" fill="#5C4A2A"/><rect x="16" y="6" width="1" height="1" fill="#5C4A2A"/><rect x="18" y="6" width="1" height="1" fill="#5C4A2A"/><rect x="19" y="6" width="1" height="1" fill="#5C4A2A"/><rect x="20" y="6" width="1" height="1" fill="#5C4A2A"/><rect x="21" y="6" width="1" height="1" fill="#5C4A2A"/><rect x="22" y="6" width="1" height="1" fill="#5C4A2A"/><rect x="23" y="6" width="1" height="1" fill="#5C4A2A"/><rect x="24" y="6" width="1" height="1" fill="#5C4A2A"/><rect x="10" y="7" width="1" height="1" fill="#5C4A2A"/><rect x="11" y="7" width="1" height="1" fill="#5C4A2A"/><rect x="14" y="7" width="1" height="1" fill="#5C4A2A"/><rect x="16" y="7" width="1" height="1" fill="#5C4A2A"/><rect x="0" y="8" width="1" height="1" fill="#5C4A2A"/><rect x="1" y="8" width="1" height="1" fill="#5C4A2A"/><rect x="5" y="8" width="1" height="1" fill="#5C4A2A"/><rect x="6" y="8" width="1" height="1" fill="#5C4A2A"/><rect x="7" y="8" width="1" height="1" fill="#5C4A2A"/><rect x="9" y="8" width="1" height="1" fill="#5C4A2A"/><rect x="11" y="8" width="1" height="1" fill="#5C4A2A"/><rect x="12" y="8" width="1" height="1" fill="#5C4A2A"/><rect x="13" y="8" width="1" height="1" fill="#5C4A2A"/><rect x="15" y="8" width="1" height="1" fill="#5C4A2A"/><rect x="16" y="8" width="1" height="1" fill="#5C4A2A"/><rect x="20" y="8" width="1" height="1" fill="#5C4A2A"/><rect x="21" y="8" width="1" height="1" fill="#5C4A2A"/><rect x="1" y="9" width="1" height="1" fill="#5C4A2A"/><rect x="2" y="9" width="1" height="1" fill="#5C4A2A"/><rect x="4" y="9" width="1" height="1" fill="#5C4A2A"/><rect x="5" y="9" width="1" height="1" fill="#5C4A2A"/><rect x="8" y="9" width="1" height="1" fill="#5C4A2A"/><rect x="9" y="9" width="1" height="1" fill="#5C4A2A"/><rect x="12" y="9" width="1" height="1" fill="#5C4A2A"/><rect x="13" y="9" width="1" height="1" fill="#5C4A2A"/><rect x="15" y="9" width="1" height="1" fill="#5C4A2A"/><rect x="16" y="9" width="1" height="1" fill="#5C4A2A"/><rect x="19" y="9" width="1" height="1" fill="#5C4A2A"/><rect x="20" y="9" width="1" height="1" fill="#5C4A2A"/><rect x="21" y="9" width="1" height="1" fill="#5C4A2A"/><rect x="22" y="9" width="1" height="1" fill="#5C4A2A"/><rect x="23" y="9" width="1" height="1" fill="#5C4A2A"/><rect x="4" y="10" width="1" height="1" fill="#5C4A2A"/><rect x="6" y="10" width="1" height="1" fill="#5C4A2A"/><rect x="8" y="10" width="1" height="1" fill="#5C4A2A"/><rect x="10" y="10" width="1" height="1" fill="#5C4A2A"/><rect x="12" y="10" width="1" height="1" fill="#5C4A2A"/><rect x="15" y="10" width="1" height="1" fill="#5C4A2A"/><rect x="16" y="10" width="1" height="1" fill="#5C4A2A"/><rect x="18" y="10" width="1" height="1" fill="#5C4A2A"/><rect x="19" y="10" width="1" height="1" fill="#5C4A2A"/><rect x="20" y="10" width="1" height="1" fill="#5C4A2A"/><rect x="21" y="10" width="1" height="1" fill="#5C4A2A"/><rect x="23" y="10" width="1" height="1" fill="#5C4A2A"/><rect x="24" y="10" width="1" height="1" fill="#5C4A2A"/><rect x="0" y="11" width="1" height="1" fill="#5C4A2A"/><rect x="1" y="11" width="1" height="1" fill="#5C4A2A"/><rect x="2" y="11" width="1" height="1" fill="#5C4A2A"/><rect x="3" y="11" width="1" height="1" fill="#5C4A2A"/><rect x="4" y="11" width="1" height="1" fill="#5C4A2A"/><rect x="8" y="11" width="1" height="1" fill="#5C4A2A"/><rect x="9" y="11" width="1" height="1" fill="#5C4A2A"/><rect x="12" y="11" width="1" height="1" fill="#5C4A2A"/><rect x="16" y="11" width="1" height="1" fill="#5C4A2A"/><rect x="17" y="11" width="1" height="1" fill="#5C4A2A"/><rect x="18" y="11" width="1" height="1" fill="#5C4A2A"/><rect x="19" y="11" width="1" height="1" fill="#5C4A2A"/><rect x="21" y="11" width="1" height="1" fill="#5C4A2A"/><rect x="24" y="11" width="1" height="1" fill="#5C4A2A"/><rect x="2" y="12" width="1" height="1" fill="#5C4A2A"/><rect x="6" y="12" width="1" height="1" fill="#5C4A2A"/><rect x="7" y="12" width="1" height="1" fill="#5C4A2A"/><rect x="8" y="12" width="1" height="1" fill="#5C4A2A"/><rect x="9" y="12" width="1" height="1" fill="#5C4A2A"/><rect x="11" y="12" width="1" height="1" fill="#5C4A2A"/><rect x="14" y="12" width="1" height="1" fill="#5C4A2A"/><rect x="15" y="12" width="1" height="1" fill="#5C4A2A"/><rect x="17" y="12" width="1" height="1" fill="#5C4A2A"/><rect x="18" y="12" width="1" height="1" fill="#5C4A2A"/><rect x="24" y="12" width="1" height="1" fill="#5C4A2A"/><rect x="0" y="13" width="1" height="1" fill="#5C4A2A"/><rect x="2" y="13" width="1" height="1" fill="#5C4A2A"/><rect x="3" y="13" width="1" height="1" fill="#5C4A2A"/><rect x="4" y="13" width="1" height="1" fill="#5C4A2A"/><rect x="5" y="13" width="1" height="1" fill="#5C4A2A"/><rect x="8" y="13" width="1" height="1" fill="#5C4A2A"/><rect x="11" y="13" width="1" height="1" fill="#5C4A2A"/><rect x="12" y="13" width="1" height="1" fill="#5C4A2A"/><rect x="14" y="13" width="1" height="1" fill="#5C4A2A"/><rect x="15" y="13" width="1" height="1" fill="#5C4A2A"/><rect x="19" y="13" width="1" height="1" fill="#5C4A2A"/><rect x="23" y="13" width="1" height="1" fill="#5C4A2A"/><rect x="0" y="14" width="1" height="1" fill="#5C4A2A"/><rect x="2" y="14" width="1" height="1" fill="#5C4A2A"/><rect x="4" y="14" width="1" height="1" fill="#5C4A2A"/><rect x="5" y="14" width="1" height="1" fill="#5C4A2A"/><rect x="6" y="14" width="1" height="1" fill="#5C4A2A"/><rect x="7" y="14" width="1" height="1" fill="#5C4A2A"/><rect x="9" y="14" width="1" height="1" fill="#5C4A2A"/><rect x="10" y="14" width="1" height="1" fill="#5C4A2A"/><rect x="14" y="14" width="1" height="1" fill="#5C4A2A"/><rect x="15" y="14" width="1" height="1" fill="#5C4A2A"/><rect x="16" y="14" width="1" height="1" fill="#5C4A2A"/><rect x="17" y="14" width="1" height="1" fill="#5C4A2A"/><rect x="19" y="14" width="1" height="1" fill="#5C4A2A"/><rect x="20" y="14" width="1" height="1" fill="#5C4A2A"/><rect x="21" y="14" width="1" height="1" fill="#5C4A2A"/><rect x="23" y="14" width="1" height="1" fill="#5C4A2A"/><rect x="24" y="14" width="1" height="1" fill="#5C4A2A"/><rect x="0" y="15" width="1" height="1" fill="#5C4A2A"/><rect x="3" y="15" width="1" height="1" fill="#5C4A2A"/><rect x="4" y="15" width="1" height="1" fill="#5C4A2A"/><rect x="12" y="15" width="1" height="1" fill="#5C4A2A"/><rect x="14" y="15" width="1" height="1" fill="#5C4A2A"/><rect x="15" y="15" width="1" height="1" fill="#5C4A2A"/><rect x="19" y="15" width="1" height="1" fill="#5C4A2A"/><rect x="21" y="15" width="1" height="1" fill="#5C4A2A"/><rect x="22" y="15" width="1" height="1" fill="#5C4A2A"/><rect x="24" y="15" width="1" height="1" fill="#5C4A2A"/><rect x="0" y="16" width="1" height="1" fill="#5C4A2A"/><rect x="2" y="16" width="1" height="1" fill="#5C4A2A"/><rect x="4" y="16" width="1" height="1" fill="#5C4A2A"/><rect x="5" y="16" width="1" height="1" fill="#5C4A2A"/><rect x="6" y="16" width="1" height="1" fill="#5C4A2A"/><rect x="7" y="16" width="1" height="1" fill="#5C4A2A"/><rect x="11" y="16" width="1" height="1" fill="#5C4A2A"/><rect x="13" y="16" width="1" height="1" fill="#5C4A2A"/><rect x="16" y="16" width="1" height="1" fill="#5C4A2A"/><rect x="17" y="16" width="1" height="1" fill="#5C4A2A"/><rect x="18" y="16" width="1" height="1" fill="#5C4A2A"/><rect x="19" y="16" width="1" height="1" fill="#5C4A2A"/><rect x="20" y="16" width="1" height="1" fill="#5C4A2A"/><rect x="22" y="16" width="1" height="1" fill="#5C4A2A"/><rect x="8" y="17" width="1" height="1" fill="#5C4A2A"/><rect x="9" y="17" width="1" height="1" fill="#5C4A2A"/><rect x="11" y="17" width="1" height="1" fill="#5C4A2A"/><rect x="12" y="17" width="1" height="1" fill="#5C4A2A"/><rect x="14" y="17" width="1" height="1" fill="#5C4A2A"/><rect x="16" y="17" width="1" height="1" fill="#5C4A2A"/><rect x="20" y="17" width="1" height="1" fill="#5C4A2A"/><rect x="0" y="18" width="1" height="1" fill="#5C4A2A"/><rect x="1" y="18" width="1" height="1" fill="#5C4A2A"/><rect x="2" y="18" width="1" height="1" fill="#5C4A2A"/><rect x="3" y="18" width="1" height="1" fill="#5C4A2A"/><rect x="4" y="18" width="1" height="1" fill="#5C4A2A"/><rect x="5" y="18" width="1" height="1" fill="#5C4A2A"/><rect x="6" y="18" width="1" height="1" fill="#5C4A2A"/><rect x="8" y="18" width="1" height="1" fill="#5C4A2A"/><rect x="9" y="18" width="1" height="1" fill="#5C4A2A"/><rect x="10" y="18" width="1" height="1" fill="#5C4A2A"/><rect x="11" y="18" width="1" height="1" fill="#5C4A2A"/><rect x="12" y="18" width="1" height="1" fill="#5C4A2A"/><rect x="13" y="18" width="1" height="1" fill="#5C4A2A"/><rect x="14" y="18" width="1" height="1" fill="#5C4A2A"/><rect x="16" y="18" width="1" height="1" fill="#5C4A2A"/><rect x="18" y="18" width="1" height="1" fill="#5C4A2A"/><rect x="20" y="18" width="1" height="1" fill="#5C4A2A"/><rect x="24" y="18" width="1" height="1" fill="#5C4A2A"/><rect x="0" y="19" width="1" height="1" fill="#5C4A2A"/><rect x="6" y="19" width="1" height="1" fill="#5C4A2A"/><rect x="8" y="19" width="1" height="1" fill="#5C4A2A"/><rect x="12" y="19" width="1" height="1" fill="#5C4A2A"/><rect x="16" y="19" width="1" height="1" fill="#5C4A2A"/><rect x="20" y="19" width="1" height="1" fill="#5C4A2A"/><rect x="23" y="19" width="1" height="1" fill="#5C4A2A"/><rect x="0" y="20" width="1" height="1" fill="#5C4A2A"/><rect x="2" y="20" width="1" height="1" fill="#5C4A2A"/><rect x="3" y="20" width="1" height="1" fill="#5C4A2A"/><rect x="4" y="20" width="1" height="1" fill="#5C4A2A"/><rect x="6" y="20" width="1" height="1" fill="#5C4A2A"/><rect x="9" y="20" width="1" height="1" fill="#5C4A2A"/><rect x="10" y="20" width="1" height="1" fill="#5C4A2A"/><rect x="11" y="20" width="1" height="1" fill="#5C4A2A"/><rect x="13" y="20" width="1" height="1" fill="#5C4A2A"/><rect x="15" y="20" width="1" height="1" fill="#5C4A2A"/><rect x="16" y="20" width="1" height="1" fill="#5C4A2A"/><rect x="17" y="20" width="1" height="1" fill="#5C4A2A"/><rect x="18" y="20" width="1" height="1" fill="#5C4A2A"/><rect x="19" y="20" width="1" height="1" fill="#5C4A2A"/><rect x="20" y="20" width="1" height="1" fill="#5C4A2A"/><rect x="22" y="20" width="1" height="1" fill="#5C4A2A"/><rect x="0" y="21" width="1" height="1" fill="#5C4A2A"/><rect x="2" y="21" width="1" height="1" fill="#5C4A2A"/><rect x="3" y="21" width="1" height="1" fill="#5C4A2A"/><rect x="4" y="21" width="1" height="1" fill="#5C4A2A"/><rect x="6" y="21" width="1" height="1" fill="#5C4A2A"/><rect x="9" y="21" width="1" height="1" fill="#5C4A2A"/><rect x="11" y="21" width="1" height="1" fill="#5C4A2A"/><rect x="12" y="21" width="1" height="1" fill="#5C4A2A"/><rect x="15" y="21" width="1" height="1" fill="#5C4A2A"/><rect x="16" y="21" width="1" height="1" fill="#5C4A2A"/><rect x="17" y="21" width="1" height="1" fill="#5C4A2A"/><rect x="18" y="21" width="1" height="1" fill="#5C4A2A"/><rect x="23" y="21" width="1" height="1" fill="#5C4A2A"/><rect x="24" y="21" width="1" height="1" fill="#5C4A2A"/><rect x="0" y="22" width="1" height="1" fill="#5C4A2A"/><rect x="2" y="22" width="1" height="1" fill="#5C4A2A"/><rect x="3" y="22" width="1" height="1" fill="#5C4A2A"/><rect x="4" y="22" width="1" height="1" fill="#5C4A2A"/><rect x="6" y="22" width="1" height="1" fill="#5C4A2A"/><rect x="12" y="22" width="1" height="1" fill="#5C4A2A"/><rect x="14" y="22" width="1" height="1" fill="#5C4A2A"/><rect x="21" y="22" width="1" height="1" fill="#5C4A2A"/><rect x="22" y="22" width="1" height="1" fill="#5C4A2A"/><rect x="24" y="22" width="1" height="1" fill="#5C4A2A"/><rect x="0" y="23" width="1" height="1" fill="#5C4A2A"/><rect x="6" y="23" width="1" height="1" fill="#5C4A2A"/><rect x="8" y="23" width="1" height="1" fill="#5C4A2A"/><rect x="11" y="23" width="1" height="1" fill="#5C4A2A"/><rect x="12" y="23" width="1" height="1" fill="#5C4A2A"/><rect x="16" y="23" width="1" height="1" fill="#5C4A2A"/><rect x="17" y="23" width="1" height="1" fill="#5C4A2A"/><rect x="19" y="23" width="1" height="1" fill="#5C4A2A"/><rect x="20" y="23" width="1" height="1" fill="#5C4A2A"/><rect x="24" y="23" width="1" height="1" fill="#5C4A2A"/><rect x="0" y="24" width="1" height="1" fill="#5C4A2A"/><rect x="1" y="24" width="1" height="1" fill="#5C4A2A"/><rect x="2" y="24" width="1" height="1" fill="#5C4A2A"/><rect x="3" y="24" width="1" height="1" fill="#5C4A2A"/><rect x="4" y="24" width="1" height="1" fill="#5C4A2A"/><rect x="5" y="24" width="1" height="1" fill="#5C4A2A"/><rect x="6" y="24" width="1" height="1" fill="#5C4A2A"/><rect x="8" y="24" width="1" height="1" fill="#5C4A2A"/><rect x="9" y="24" width="1" height="1" fill="#5C4A2A"/><rect x="10" y="24" width="1" height="1" fill="#5C4A2A"/><rect x="11" y="24" width="1" height="1" fill="#5C4A2A"/><rect x="14" y="24" width="1" height="1" fill="#5C4A2A"/><rect x="16" y="24" width="1" height="1" fill="#5C4A2A"/><rect x="18" y="24" width="1" height="1" fill="#5C4A2A"/><rect x="21" y="24" width="1" height="1" fill="#5C4A2A"/><rect x="24" y="24" width="1" height="1" fill="#5C4A2A"/></svg>
            </div>
            <div>
              <div style={{fontSize:10,color:GOLD_DARK,fontWeight:600,letterSpacing:1.5,marginBottom:2}}>Íntegra Clínica Odontológica</div>
              <div style={{fontSize:9,color:"#9A8060"}}>www.odontologiaintegra.com.br · WhatsApp (48) 98404-2890 · (48) 3234-1002</div>
              <div style={{fontSize:9,color:"#9A8060",marginTop:1}}>Rua Lauro Linhares, 1849, Sala 204 — Trindade, Florianópolis/SC</div>
            </div>
            <div className="rel-page-number" style={{marginLeft:"auto",fontSize:8,color:"#ccc",fontStyle:"italic"}}/>
          </div>
      </div>
    </div>
  );
}

const p4Initial = {
  itens: null,
  customProcs: [],
  procsBase: null,
  ordemProcs: [], // IDs na ordem de apresentação
};

const p3Initial = {vb:"",ds:0,dc:"",fc:[],fa:null,bm:"avista",bp:"6",bj:"sem_juros",bi:"3",ci:"0",cp:null,cpSel:"",bpSel:"",tb:"calc",entrada:false,entradaTipo:"pct",entradaVal:"30",saldoTipo:"parcelado",ct:false,bt:false,quemPaga:"comprador",boletoComDesconto:false,modoRel:"soma"};


// ─── CALCULADORA FLUTUANTE ───────────────────────────
function CalculadoraFlutuante() {
  const [aberta, setAberta] = useState(false);
  const [display, setDisplay] = useState("0");
  const [expr, setExpr] = useState("");
  const [historico, setHistorico] = useState([]);
  const [esperandoOperando, setEsperandoOperando] = useState(false);

  const pressionar = (val) => {
    if(val==="C") { setDisplay("0"); setExpr(""); setEsperandoOperando(false); return; }
    if(val==="⌫") {
      setDisplay(d => d.length>1 ? d.slice(0,-1) : "0");
      return;
    }
    if(val==="%") {
      const n = parseFloat(display);
      if(!isNaN(n)) {
        // Se há expressão pendente (ex: "500-"), calcula % do primeiro operando
        if(expr) {
          const match = expr.match(/(-?\d+\.?\d*)[+\-*/]$/);
          if(match) {
            const base = parseFloat(match[1]);
            const pctVal = base * n / 100;
            setDisplay(String(pctVal));
            return;
          }
        }
        // Sem operação pendente: divide por 100
        setDisplay(String(n/100));
      }
      return;
    }
    if(["+","-","×","÷"].includes(val)) {
      const op = val==="×"?"*":val==="÷"?"/":val;
      setExpr(display+op);
      setEsperandoOperando(true);
      return;
    }
    if(val==="=") {
      try {
        const full = expr + display;
        // eslint-disable-next-line no-new-func
        const result = Function('"use strict"; return ('+full+')')();
        const res = parseFloat(result.toFixed(8)).toString();
        setHistorico(h=>[{expr:full,res},...h.slice(0,9)]);
        setDisplay(res);
        setExpr("");
        setEsperandoOperando(false);
      } catch(e) { setDisplay("Erro"); setExpr(""); }
      return;
    }
    if(val===".") {
      if(esperandoOperando) { setDisplay("0."); setEsperandoOperando(false); return; }
      if(!display.includes(".")) setDisplay(d=>d+".");
      return;
    }
    if(esperandoOperando) { setDisplay(val); setEsperandoOperando(false); }
    else setDisplay(d => d==="0"||d==="Erro" ? val : d+val);
  };

  const btns = [
    [{l:"C",c:"#5C4A2A"},{l:"⌫",c:"#5C4A2A"},{l:"%",c:"#5C4A2A"},{l:"÷",c:GOLD_DARK}],
    [{l:"7"},{l:"8"},{l:"9"},{l:"×",c:GOLD_DARK}],
    [{l:"4"},{l:"5"},{l:"6"},{l:"-",c:GOLD_DARK}],
    [{l:"1"},{l:"2"},{l:"3"},{l:"+",c:GOLD_DARK}],
    [{l:"0",w:2},{l:"."},{l:"=",c:GOLD_DARK}],
  ];

  return (
    <>
      {/* Botão flutuante */}
      <div className="no-print" onClick={()=>setAberta(!aberta)} style={{
        position:"fixed",bottom:76,left:16,zIndex:200,
        background:aberta?"#3D1F4E":"#5C4A2A",color:"#fff",
        borderRadius:24,padding:"9px 13px",fontSize:13,fontWeight:700,
        cursor:"pointer",boxShadow:"0 3px 12px rgba(0,0,0,0.3)",
        display:"flex",alignItems:"center",gap:5,
      }}>🧮</div>

      {/* Painel */}
      {aberta&&(
        <div className="no-print" style={{
          position:"fixed",bottom:130,left:16,zIndex:300,
          background:"#1A1A1A",borderRadius:16,
          boxShadow:"0 8px 32px rgba(0,0,0,0.5)",
          width:240,overflow:"hidden",
        }}>
          {/* Display */}
          <div style={{padding:"12px 16px 8px",textAlign:"right"}}>
            <div style={{fontSize:10,color:"#666",minHeight:16}}>{expr}</div>
            <div style={{fontSize:32,fontWeight:300,color:"#fff",lineHeight:1.2,wordBreak:"break-all"}}>{display}</div>
          </div>

          {/* Histórico */}
          {historico.length>0&&(
            <div style={{maxHeight:120,overflowY:"auto",padding:"6px 12px",borderBottom:"1px solid #333",background:"#222"}}>
              <div style={{fontSize:8,letterSpacing:2,textTransform:"uppercase",color:"#888",marginBottom:4}}>Histórico</div>
              {historico.map((h,i)=>(
                <div key={i} onClick={()=>{setDisplay(h.res);setExpr("");}} style={{padding:"5px 0",borderBottom:"1px solid #333",cursor:"pointer"}}>
                  <div style={{fontSize:10,color:"#aaa",textAlign:"right"}}>{h.expr} =</div>
                  <div style={{fontSize:14,color:"#fff",textAlign:"right",fontWeight:400}}>{h.res}</div>
                </div>
              ))}
            </div>
          )}

          {/* Botões */}
          <div style={{padding:8,display:"flex",flexDirection:"column",gap:6}}>
            {btns.map((row,ri)=>(
              <div key={ri} style={{display:"flex",gap:6}}>
                {row.map((btn,bi)=>(
                  <div key={bi} onClick={()=>pressionar(btn.l)} style={{
                    flex:btn.w||1,padding:"14px 0",borderRadius:10,
                    background:btn.c||"#333",color:"#fff",
                    fontSize:16,fontWeight:500,textAlign:"center",cursor:"pointer",
                    userSelect:"none",transition:"opacity 0.1s",
                  }}>{btn.l}</div>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}
    </>
  );
}


// ─── HOOK DE DESFAZER ────────────────────────────────
function undoReducer(state, action) {
  switch(action.type) {
    case "SET": {
      const novo = typeof action.payload === "function" ? action.payload(state.history[state.index]) : action.payload;
      const hist = state.history.slice(0, state.index + 1);
      hist.push(novo);
      if(hist.length > 20) hist.shift();
      return {history: hist, index: hist.length - 1};
    }
    case "UNDO":
      return state.index > 0 ? {...state, index: state.index - 1} : state;
    default:
      return state;
  }
}

function useUndo(initialState) {
  const [undoState, dispatch] = React.useReducer(undoReducer, {
    history: [initialState],
    index: 0,
  });

  const state = undoState.history[undoState.index];
  const setState = (newState) => dispatch({type:"SET", payload:newState});
  const desfazer = () => dispatch({type:"UNDO"});
  const podeDesfazer = undoState.index > 0;

  return [state, setState, desfazer, podeDesfazer];
}



// ─── GOOGLE DRIVE INTEGRATION ────────────────────────
const GDRIVE_CLIENT_ID = "608550621257-trrkg2omi2g74he41282ka2qbue4nein.apps.googleusercontent.com";
const GDRIVE_ORIGIN = "https://integra-clinica-three.vercel.app";
const GDRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
const GDRIVE_FOLDER_NAME = "Íntegra Clínica — Atendimentos";
const GDRIVE_SCANS_FOLDER_NAME = "Íntegra Clínica — Prontuários Escaneados";
let _gdriveScansFolderId = null;

let _gdriveToken = null;
let _gdriveFolderId = null;
const _driveListeners = new Set();
function onDriveLogin(fn) { _driveListeners.add(fn); return ()=>_driveListeners.delete(fn); }
function notifyDriveLogin() {
  try {
    if(_gdriveToken) {
      localStorage.setItem("integra_gdrive_token", _gdriveToken);
      localStorage.setItem("integra_gdrive_token_time", String(Date.now()));
    } else {
      localStorage.removeItem("integra_gdrive_token");
      localStorage.removeItem("integra_gdrive_token_time");
    }
  } catch(e){}
  _driveListeners.forEach(fn=>fn(!!_gdriveToken));
}
function useDriveLogado() {
  const [logado, setLogado] = React.useState(!!_gdriveToken);
  React.useEffect(()=>{ const unsub = onDriveLogin(setLogado); return unsub; },[]);
  return logado;
}

// Notificação leve para listas de pacientes na nuvem se atualizarem sozinhas após qualquer salvamento
const _dataChangeListeners = new Set();
function onDriveDataChanged(fn) { _dataChangeListeners.add(fn); return ()=>_dataChangeListeners.delete(fn); }
function notifyDriveDataChanged() { _dataChangeListeners.forEach(fn=>fn()); }

// Restaurar token Google do localStorage ao carregar
function gdriveRestaurarToken() {
  try {
    const token = localStorage.getItem("integra_gdrive_token");
    const time = localStorage.getItem("integra_gdrive_token_time");
    if(token && time) {
      const elapsed = Date.now() - Number(time);
      if(elapsed < 50 * 60 * 1000) {
        _gdriveToken = token;
        _driveListeners.forEach(fn=>fn(true));
        gdriveIniciarRenovacao();
        return true;
      } else {
        localStorage.removeItem("integra_gdrive_token");
        localStorage.removeItem("integra_gdrive_token_time");
      }
    }
  } catch(e){}
  return false;
}

// Timer para renovar token silenciosamente a cada 45min
let _gdriveRenovarTimer = null;
function gdriveIniciarRenovacao() {
  if(_gdriveRenovarTimer) clearTimeout(_gdriveRenovarTimer);
  _gdriveRenovarTimer = setTimeout(async () => {
    if(!_gdriveToken) return;
    try {
      await gdriveEnsureScript();
      const tc = window.google.accounts.oauth2.initTokenClient({
        client_id: GDRIVE_CLIENT_ID,
        scope: GDRIVE_SCOPE,
        callback: (r) => {
          if(r.access_token) { _gdriveToken = r.access_token; notifyDriveLogin(); gdriveIniciarRenovacao(); }
          else { _gdriveToken = null; notifyDriveLogin(); }
        },
        // Renovação silenciosa falhou (sessão do Google expirou, cookies de terceiros
        // bloqueados, etc.) — antes isso ficava em silêncio e o sistema continuava
        // mostrando "Trocar conta" como se estivesse tudo certo, mesmo sem funcionar de
        // verdade. Agora, ao falhar, o login é marcado como encerrado e a tela já mostra
        // o botão de entrar novamente, sem precisar adivinhar.
        error_callback: () => { _gdriveToken = null; notifyDriveLogin(); },
      });
      tc.requestAccessToken({prompt: ""});
    } catch(e){ _gdriveToken = null; notifyDriveLogin(); }
  }, 45 * 60 * 1000);
}

// Executar restauração ao carregar o módulo
gdriveRestaurarToken();

// ─── GERAR PDF COM CABEÇALHO/RODAPÉ EM TODAS AS PÁGINAS ─────────────────────
let _html2canvas = null;
let _jsPDF = null;

async function gerarPDFRelatorio() {
  // Importar libs dinamicamente (instaladas via npm)
  if(!_html2canvas) {
    const mod = await import("html2canvas");
    _html2canvas = mod.default || mod;
  }
  if(!_jsPDF) {
    const mod = await import("jspdf");
    _jsPDF = mod.jsPDF || mod.default;
  }

  const html2canvas = _html2canvas;
  const jsPDF = _jsPDF;

  // Esperar elementos aparecerem (max 3s)
  let headerEl, contentEl, footerEl;
  for(let i = 0; i < 30; i++) {
    headerEl = document.querySelector(".rel-header");
    contentEl = document.querySelector(".rel-content");
    footerEl = document.querySelector(".rel-footer");
    if(headerEl && contentEl && footerEl) break;
    await new Promise(r => setTimeout(r, 100));
  }

  if(!headerEl || !contentEl || !footerEl) {
    alert("Erro: Relatório não encontrado. Tente novamente.");
    return;
  }

  // Configurações A4
  const scale = 2;
  const pageW = 210;
  const pageH = 297;
  const marginL = 10;
  const marginR = 10;
  const marginTop = 8;
  const marginBot = 8;
  const contentW = pageW - marginL - marginR;

  // html2canvas config — foreignObjectRendering evita problema de iframe
  // ignoreElements: o PDF é gerado tirando uma "foto" da tela atual, então ele não
  // respeita sozinho a regra @media print que já escondemos os controles de edição
  // (botões de reordenar, editar texto etc.) — por isso pedimos aqui pra pular
  // qualquer elemento marcado como .no-print, igual a impressão comum já faz.
  const h2cOpts = { scale, useCORS: true, backgroundColor: "#ffffff", foreignObjectRendering: false, allowTaint: true, logging: false, ignoreElements: (el) => el.classList && el.classList.contains("no-print") };

  // Capturar imagens
  const headerCanvas = await html2canvas(headerEl, h2cOpts);
  const footerCanvas = await html2canvas(footerEl, h2cOpts);
  const contentCanvas = await html2canvas(contentEl, h2cOpts);

  const headerImg = headerCanvas.toDataURL("image/png");
  const footerImg = footerCanvas.toDataURL("image/png");

  // Alturas em mm
  const headerH = (headerCanvas.height / headerCanvas.width) * contentW;
  const footerH = (footerCanvas.height / footerCanvas.width) * contentW;
  const gapHeader = 6; // margem entre header e conteúdo
  const gapFooter = 6; // margem entre conteúdo e footer
  const espacoConteudo = pageH - marginTop - marginBot - headerH - footerH - gapHeader - gapFooter;
  const contentTotalH = (contentCanvas.height / contentCanvas.width) * contentW;
  const numPages = Math.ceil(contentTotalH / espacoConteudo);

  // Criar PDF
  const pdf = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });

  for(let pg = 0; pg < numPages; pg++) {
    if(pg > 0) pdf.addPage();

    // Header em todas as páginas (a linha dourada já está no borderBottom do header)
    pdf.addImage(headerImg, "PNG", marginL, marginTop, contentW, headerH);

    // Fatia do conteúdo para esta página
    const yInicio = pg * espacoConteudo;
    const yContent = marginTop + headerH + gapHeader;
    const sliceH = Math.min(espacoConteudo, contentTotalH - yInicio);
    const sliceHpx = (sliceH / contentTotalH) * contentCanvas.height;
    const yInicioPx = (yInicio / contentTotalH) * contentCanvas.height;

    const sliceCanvas = document.createElement("canvas");
    sliceCanvas.width = contentCanvas.width;
    sliceCanvas.height = Math.ceil(sliceHpx);
    const ctx = sliceCanvas.getContext("2d");
    ctx.drawImage(contentCanvas, 0, yInicioPx, contentCanvas.width, sliceHpx, 0, 0, contentCanvas.width, Math.ceil(sliceHpx));

    const sliceImg = sliceCanvas.toDataURL("image/png");
    pdf.addImage(sliceImg, "PNG", marginL, yContent, contentW, sliceH);

    // Footer em todas as páginas (a linha dourada já está no borderTop do footer)
    const footerY = pageH - marginBot - footerH;
    pdf.addImage(footerImg, "PNG", marginL, footerY, contentW, footerH);

    // Página X de Y
    pdf.setFontSize(7);
    pdf.setTextColor(180, 180, 180);
    pdf.text("Pagina " + (pg + 1) + " de " + numPages, pageW - marginR - 2, pageH - marginBot + 2, { align: "right" });
  }

  // Download direto em vez de abrir aba (evita bloqueio de popup)
  pdf.save("Integra_Relatorio.pdf");
}

async function gdriveEnsureScript() {
  if(window.google && window.google.accounts) return;
  // Check if already loading
  const existing = document.querySelector('script[src*="accounts.google.com/gsi"]');
  if(existing) {
    await new Promise((res,rej)=>{
      let t=0;
      const iv=setInterval(()=>{
        t+=100;
        if(window.google&&window.google.accounts){clearInterval(iv);res();}
        if(t>8000){clearInterval(iv);rej(new Error("Timeout"));}
      },100);
    });
    return;
  }
  await new Promise((res,rej)=>{
    const s=document.createElement("script");
    s.src="https://accounts.google.com/gsi/client";
    s.async=true;
    s.onload=res; s.onerror=rej;
    document.head.appendChild(s);
  });
}

async function gdriveLogin(forcarSelecao) {
  await gdriveEnsureScript();
  return new Promise((resolve,reject)=>{
    const tc = window.google.accounts.oauth2.initTokenClient({
      client_id: GDRIVE_CLIENT_ID,
      scope: GDRIVE_SCOPE,
      callback: (r)=>{
        if(r.access_token){ _gdriveToken=r.access_token; notifyDriveLogin(); gdriveIniciarRenovacao(); resolve(r.access_token); }
        else reject(new Error("Login cancelado"));
      },
      error_callback: (err)=>{
        reject(new Error(err.type||"Erro OAuth"));
      },
    });
    if(forcarSelecao && _gdriveToken) {
      try { window.google.accounts.oauth2.revoke(_gdriveToken); } catch(e){}
      _gdriveToken = null;
    }
    tc.requestAccessToken({prompt: forcarSelecao ? "consent" : "select_account"});
  });
}

async function gdriveGetFolder() {
  if(_gdriveFolderId) return _gdriveFolderId;
  const res = await fetch(
    "https://www.googleapis.com/drive/v3/files?q=name%3D%27"+encodeURIComponent(GDRIVE_FOLDER_NAME)+"%27+and+mimeType%3D%27application%2Fvnd.google-apps.folder%27+and+trashed%3Dfalse&fields=files(id)",
    {headers:{Authorization:"Bearer "+_gdriveToken}}
  );
  if(res.status===401) { _gdriveToken=null; notifyDriveLogin(); throw new Error("Sessão do Google expirou — entre novamente."); }
  const d = await res.json();
  if(d.files && d.files.length>0){ _gdriveFolderId=d.files[0].id; return _gdriveFolderId; }
  const cr = await fetch("https://www.googleapis.com/drive/v3/files",{
    method:"POST",
    headers:{Authorization:"Bearer "+_gdriveToken,"Content-Type":"application/json"},
    body:JSON.stringify({name:GDRIVE_FOLDER_NAME,mimeType:"application/vnd.google-apps.folder"}),
  });
  const pasta = await cr.json();
  _gdriveFolderId=pasta.id;
  return _gdriveFolderId;
}

async function gdriveGetScansFolder() {
  if(_gdriveScansFolderId) return _gdriveScansFolderId;
  const res = await fetch(
    "https://www.googleapis.com/drive/v3/files?q=name%3D%27"+encodeURIComponent(GDRIVE_SCANS_FOLDER_NAME)+"%27+and+mimeType%3D%27application%2Fvnd.google-apps.folder%27+and+trashed%3Dfalse&fields=files(id)",
    {headers:{Authorization:"Bearer "+_gdriveToken}}
  );
  const d = await res.json();
  if(d.files && d.files.length>0){ _gdriveScansFolderId=d.files[0].id; return _gdriveScansFolderId; }
  const cr = await fetch("https://www.googleapis.com/drive/v3/files",{
    method:"POST",
    headers:{Authorization:"Bearer "+_gdriveToken,"Content-Type":"application/json"},
    body:JSON.stringify({name:GDRIVE_SCANS_FOLDER_NAME,mimeType:"application/vnd.google-apps.folder"}),
  });
  const pasta = await cr.json();
  _gdriveScansFolderId=pasta.id;
  return _gdriveScansFolderId;
}

// Pasta reserva: toda vez que um atendimento é salvo, uma cópia extra vai pra cá também —
// pasta separada da principal, sem sobrepor nunca (cada salvamento vira um arquivo novo),
// como segunda linha de defesa contra perda de dado (mesmo que algo afete a pasta principal).
const GDRIVE_BACKUP_FOLDER_NAME = "Íntegra Clínica — Backup";
let _gdriveBackupFolderId = null;
async function gdriveGetBackupFolder() {
  if(_gdriveBackupFolderId) return _gdriveBackupFolderId;
  const res = await fetch(
    "https://www.googleapis.com/drive/v3/files?q=name%3D%27"+encodeURIComponent(GDRIVE_BACKUP_FOLDER_NAME)+"%27+and+mimeType%3D%27application%2Fvnd.google-apps.folder%27+and+trashed%3Dfalse&fields=files(id)",
    {headers:{Authorization:"Bearer "+_gdriveToken}}
  );
  const d = await res.json();
  if(d.files && d.files.length>0){ _gdriveBackupFolderId=d.files[0].id; return _gdriveBackupFolderId; }
  const cr = await fetch("https://www.googleapis.com/drive/v3/files",{
    method:"POST",
    headers:{Authorization:"Bearer "+_gdriveToken,"Content-Type":"application/json"},
    body:JSON.stringify({name:GDRIVE_BACKUP_FOLDER_NAME,mimeType:"application/vnd.google-apps.folder"}),
  });
  const pasta = await cr.json();
  _gdriveBackupFolderId=pasta.id;
  return _gdriveBackupFolderId;
}
async function gdriveBackupAtendimento(atendimento) {
  // Nunca deve travar nem atrasar o salvamento principal — falhas aqui são só registradas.
  try {
    const folderId = await gdriveGetBackupFolder();
    const cpfDigits = (atendimento.cpf||"").replace(/\D/g,"") || "semcpf";
    const nome = "integra_"+cpfDigits+"_"+(atendimento.paciente||"p").replace(/[\/\\:*?"<>|]/g,"_")+"_"+Date.now()+".json";
    const metadata = {name:nome,mimeType:"application/json",parents:[folderId]};
    const form = new FormData();
    form.append("metadata",new Blob([JSON.stringify(metadata)],{type:"application/json"}));
    form.append("file",new Blob([JSON.stringify(atendimento,null,2)],{type:"application/json"}));
    await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart",{method:"POST",headers:{Authorization:"Bearer "+_gdriveToken},body:form});
  } catch(e) { console.error("Backup automático falhou:", e); }
}

// Comprime uma imagem (File/Blob) no navegador antes do upload — reduz de ~3-8MB para ~150-350KB
async function comprimirImagem(file, maxLargura=1600, qualidade=0.75) {
  const bitmap = await createImageBitmap(file);
  const escala = Math.min(1, maxLargura / bitmap.width);
  const w = Math.round(bitmap.width * escala), h = Math.round(bitmap.height * escala);
  const canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(bitmap, 0, 0, w, h);
  return new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", qualidade));
}

const EXTENSOES_MIME = {
  "application/pdf": "pdf",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "image/jpeg": "jpg",
  "image/png": "png",
};
async function gdriveUploadScanUmaVez(blob, mimeType, cpfPaciente, nomePaciente, indice) {
  const folderId = await gdriveGetScansFolder();
  const ext = EXTENSOES_MIME[mimeType] || "bin";
  const nomeBase = "scan_"+(cpfPaciente||"sem_cpf")+"_"+(nomePaciente||"").replace(/[\/\\:*?"<>|]/g,"_").slice(0,25);
  const nome = nomeBase+"_"+Date.now()+"_"+indice+"."+ext;
  const metadata = {name:nome,mimeType,parents:[folderId]};
  const form = new FormData();
  form.append("metadata",new Blob([JSON.stringify(metadata)],{type:"application/json"}));
  form.append("file",blob);
  const res = await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink,thumbnailLink,mimeType",{method:"POST",headers:{Authorization:"Bearer "+_gdriveToken},body:form});
  const dados = await res.json();
  if(!res.ok || dados.error) throw new Error((dados.error&&dados.error.message)||("Falha no upload (HTTP "+res.status+")"));
  return dados;
}
async function gdriveUploadScan(blob, mimeType, cpfPaciente, nomePaciente, indice) {
  if(!_gdriveToken) throw new Error("Não autenticado");
  // O Drive pode falhar de forma passageira (token renovando, instabilidade momentânea)
  // sem que isso apareça como erro de rede — por isso confirmamos o resultado de verdade
  // e tentamos mais uma vez automaticamente antes de desistir.
  try {
    return await gdriveUploadScanUmaVez(blob, mimeType, cpfPaciente, nomePaciente, indice);
  } catch(e) {
    await new Promise(r=>setTimeout(r,1200));
    return await gdriveUploadScanUmaVez(blob, mimeType, cpfPaciente, nomePaciente, indice);
  }
}

async function gdriveListarScans(cpfPaciente) {
  if(!_gdriveToken) throw new Error("Não autenticado");
  const folderId = await gdriveGetScansFolder();
  const q = "%27"+folderId+"%27+in+parents+and+trashed%3Dfalse+and+name+contains+%27scan_%27";
  // A pasta de escaneamentos é compartilhada entre todos os pacientes, e o Drive só
  // devolve até 100 arquivos por vez — sem percorrer as páginas seguintes, arquivos de
  // pacientes mais antigos ficavam de fora da busca conforme a pasta crescia.
  let all = [], pageToken = "";
  do {
    const url = "https://www.googleapis.com/drive/v3/files?q="+q+"&fields=files(id,name,webViewLink,thumbnailLink,createdTime,mimeType),nextPageToken&orderBy=createdTime&pageSize=100"+(pageToken?"&pageToken="+pageToken:"");
    const res = await fetch(url, {headers:{Authorization:"Bearer "+_gdriveToken}});
    const d = await res.json();
    if(d.files) all = all.concat(d.files);
    pageToken = d.nextPageToken || "";
  } while(pageToken);
  if(!cpfPaciente) return all;
  return all.filter(f=>f.name.includes("scan_"+cpfPaciente));
}

async function gdriveExcluirScan(fileId) {
  if(!_gdriveToken) throw new Error("Não autenticado");
  await fetch("https://www.googleapis.com/drive/v3/files/"+fileId,{method:"DELETE",headers:{Authorization:"Bearer "+_gdriveToken}});
}

// thumbnailLink do Drive exige sessão autenticada do Google — não funciona em <img> direto.
// Baixamos o arquivo com o token da API e criamos uma URL local (blob) para exibir.
async function gdriveBaixarPreview(fileId, mimeType) {
  const res = await fetch("https://www.googleapis.com/drive/v3/files/"+fileId+"?alt=media",{headers:{Authorization:"Bearer "+_gdriveToken}});
  if(!res.ok) throw new Error("Falha ao baixar imagem");
  const bytes = await res.arrayBuffer();
  // Força o tipo do blob com o mimeType já conhecido do arquivo (em vez de confiar só no
  // cabeçalho da resposta do Drive) — é isso que faz o navegador abrir um PDF em
  // visualização, em vez de simplesmente baixar o arquivo.
  const blob = new Blob([bytes], {type: mimeType || "application/octet-stream"});
  return URL.createObjectURL(blob);
}

async function gdriveListarScansComPreview(cpfPaciente) {
  const lista = await gdriveListarScans(cpfPaciente);
  return Promise.all(lista.map(async f => {
    const ehImagem = (f.mimeType||"").startsWith("image/");
    try { return {...f, _ehImagem: ehImagem, _previewUrl: await gdriveBaixarPreview(f.id, f.mimeType)}; }
    catch(e) { return {...f, _ehImagem: ehImagem, _previewUrl: null}; }
  }));
}

async function gdriveListarArquivos(folderId, cpf) {
  const cpfDigits = (cpf||"").replace(/\D/g,"");
  // Sem CPF não há como saber de quem é um arquivo — nunca casar com "paciente sem CPF" de ninguém.
  if(!cpfDigits) return [];
  const q = "%27"+folderId+"%27+in+parents+and+trashed%3Dfalse+and+name+contains+%27integra_%27";
  const res = await fetch("https://www.googleapis.com/drive/v3/files?q="+q+"&fields=files(id,name)",{headers:{Authorization:"Bearer "+_gdriveToken}});
  const d = await res.json();
  const all = d.files||[];
  // Correspondência exata por CPF no nome do arquivo — antes usava só os primeiros
  // caracteres do nome do paciente, o que fazia pacientes com nomes parecidos
  // (ex: "Maria da Silva Santos" e "Maria da Silva Souza") serem tratados como
  // o mesmo cadastro, podendo sobrepor o arquivo errado ao salvar.
  return all.filter(f=>f.name.includes("integra_"+cpfDigits+"_"));
}

// Arquivo cujo NOME tem o CPF de uma pessoa mas cujo CONTEÚDO é de outra (resíduo de gravações antigas).
// Nunca apaga: se o dono verdadeiro não tem outro arquivo, renomeia com o CPF dele; se já tem, move
// para a pasta de revisão. Em ambos os casos o CPF do nome deixa de apontar para o conteúdo errado.
const GDRIVE_REVISAO_FOLDER_NAME = "Íntegra Clínica — Revisão";
async function gdriveGetRevisaoFolder() {
  const h = {Authorization:"Bearer "+_gdriveToken};
  const r = await fetch("https://www.googleapis.com/drive/v3/files?q=name%3D%27"+encodeURIComponent(GDRIVE_REVISAO_FOLDER_NAME)+"%27+and+mimeType%3D%27application%2Fvnd.google-apps.folder%27+and+trashed%3Dfalse&fields=files(id)",{headers:h});
  const d = await r.json();
  if(d.files && d.files.length>0) return d.files[0].id;
  const cr = await fetch("https://www.googleapis.com/drive/v3/files",{method:"POST",headers:{...h,"Content-Type":"application/json"},body:JSON.stringify({name:GDRIVE_REVISAO_FOLDER_NAME,mimeType:"application/vnd.google-apps.folder"})});
  const pasta = await cr.json();
  if(!pasta.id) throw new Error("não foi possível criar a pasta de revisão");
  return pasta.id;
}
async function gdriveResolverArquivoMisturado(arq, cpfDentro, nomeDentro, donoTemOutro) {
  const h = {Authorization:"Bearer "+_gdriveToken,"Content-Type":"application/json"};
  const folderId = await gdriveGetFolder();
  if(cpfDentro && !donoTemOutro) {
    const novoNome = nomeArquivoPaciente(cpfDentro, (nomeDentro||"p"), arq.name);
    const res = await fetch("https://www.googleapis.com/drive/v3/files/"+arq.id,{method:"PATCH",headers:h,body:JSON.stringify({name:novoNome})});
    if(!res.ok) throw new Error("falha ao renomear ("+res.status+")");
    return "renomeado";
  }
  const rev = await gdriveGetRevisaoFolder();
  const res = await fetch("https://www.googleapis.com/drive/v3/files/"+arq.id+"?addParents="+rev+"&removeParents="+folderId,{method:"PATCH",headers:h,body:JSON.stringify({name:"REVISAR_"+arq.name})});
  if(!res.ok) throw new Error("falha ao mover ("+res.status+")");
  return "movido";
}

// ─── MODELOS DE PROCEDIMENTOS (TEMPLATES) ────────────────────────────────────
const MODELOS_FB_PATH = "modelos_procedimentos";
const EQUIPE_FB_PATH = "equipe_clinica";
async function salvarEquipeFirebase(equipe) {
  if(!_fbDb) return;
  try { await _fbDb.ref(EQUIPE_FB_PATH).set(equipe); } catch(e) { console.error("Firebase equipe save error:", e); }
}
const MODELOS_DRIVE_FILENAME = "Integra_Modelos_Procedimentos.json";

async function fbSalvarModelos(modelos) {
  if(!_fbDb) return;
  try { await _fbDb.ref(MODELOS_FB_PATH).set(modelos); } catch(e) { console.error("Firebase modelos save error:", e); }
}

async function fbCarregarModelos() {
  if(!_fbDb) return null;
  try {
    const snap = await _fbDb.ref(MODELOS_FB_PATH).once("value");
    const data = snap.val();
    if(!data) return [];
    return Array.isArray(data) ? data : Object.values(data);
  } catch(e) { console.error("Firebase modelos load error:", e); return null; }
}

async function gdriveSalvarModelos(modelos) {
  if(!_gdriveToken) return;
  try {
    const folderId = await gdriveGetFolder();
    const busca = await fetch("https://www.googleapis.com/drive/v3/files?q=name%3D'"+encodeURIComponent(MODELOS_DRIVE_FILENAME)+"'+and+'"+folderId+"'+in+parents+and+trashed%3Dfalse&fields=files(id,name)",{headers:{Authorization:"Bearer "+_gdriveToken}});
    const res = await busca.json();
    const conteudo = JSON.stringify(modelos, null, 2);
    const blob = new Blob([conteudo], {type:"application/json"});
    if(res.files && res.files.length > 0) {
      await fetch("https://www.googleapis.com/upload/drive/v3/files/"+res.files[0].id+"?uploadType=media",{method:"PATCH",headers:{Authorization:"Bearer "+_gdriveToken,"Content-Type":"application/json"},body:blob});
    } else {
      const meta = JSON.stringify({name:MODELOS_DRIVE_FILENAME,parents:[folderId],mimeType:"application/json"});
      const form = new FormData();
      form.append("metadata", new Blob([meta],{type:"application/json"}));
      form.append("file", blob);
      await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart",{method:"POST",headers:{Authorization:"Bearer "+_gdriveToken},body:form});
    }
  } catch(e) { console.error("Drive modelos save error:", e); }
}

async function gdriveCarregarModelos() {
  if(!_gdriveToken) return null;
  try {
    const folderId = await gdriveGetFolder();
    const busca = await fetch("https://www.googleapis.com/drive/v3/files?q=name%3D'"+encodeURIComponent(MODELOS_DRIVE_FILENAME)+"'+and+'"+folderId+"'+in+parents+and+trashed%3Dfalse&fields=files(id)",{headers:{Authorization:"Bearer "+_gdriveToken}});
    const res = await busca.json();
    if(!res.files || res.files.length === 0) return null;
    const conteudo = await fetch("https://www.googleapis.com/drive/v3/files/"+res.files[0].id+"?alt=media",{headers:{Authorization:"Bearer "+_gdriveToken}});
    return await conteudo.json();
  } catch(e) { console.error("Drive modelos load error:", e); return null; }
}

async function salvarModeloProcedimento(modelo, modelosAtuais) {
  const novos = [...modelosAtuais.filter(m=>m.id!==modelo.id), modelo];
  // Salvar em 3 camadas: localStorage (imediato) + Firebase + Drive
  try { localStorage.setItem("integra_modelos_v1", JSON.stringify(novos)); } catch(e){}
  fbSalvarModelos(novos).catch(()=>{});
  gdriveSalvarModelos(novos); // async sem await (backup)
  return novos;
}

async function deletarModeloProcedimento(id, modelosAtuais) {
  const novos = modelosAtuais.filter(m=>m.id!==id);
  try { localStorage.setItem("integra_modelos_v1", JSON.stringify(novos)); } catch(e){}
  fbSalvarModelos(novos).catch(()=>{});
  gdriveSalvarModelos(novos);
  return novos;
}

async function carregarModelosProcedimentos() {
  // 1. Tenta localStorage (mais rápido, sempre disponível)
  try {
    const local = JSON.parse(localStorage.getItem("integra_modelos_v1")||"[]");
    if(local && local.length > 0) return local;
  } catch(e){}
  // 2. Tenta Firebase
  const fb = await fbCarregarModelos();
  if(fb && fb.length > 0) {
    try { localStorage.setItem("integra_modelos_v1", JSON.stringify(fb)); } catch(e){}
    return fb;
  }
  // 3. Tenta Drive
  const drive = await gdriveCarregarModelos();
  if(drive && drive.length > 0) {
    try { localStorage.setItem("integra_modelos_v1", JSON.stringify(drive)); } catch(e){}
    fbSalvarModelos(drive);
    return drive;
  }
  return [];
}

async function gdriveSalvarAtendimento(atendimento, sobrepor=false, alvo=null) {
  if(!_gdriveToken) throw new Error("Não autenticado");
  const folderId = await gdriveGetFolder();
  const cpfDigits = (atendimento.cpf||"").replace(/\D/g,"") || "semcpf";
  const nomeBase = "integra_"+cpfDigits+"_"+(atendimento.paciente||"p").replace(/[\/\\:*?"<>|]/g,"_");
  const json = JSON.stringify(atendimento,null,2);

  // Arquivo já vinculado a ESTE paciente (conferido pelo dono): atualiza direto, sem perguntar.
  if(alvo && sobrepor !== "novo") {
    await gdriveCopiarParaBackup(alvo.id, alvo.name);
    const form = new FormData();
    form.append("metadata",new Blob([JSON.stringify({name:alvo.name})],{type:"application/json"}));
    form.append("file",new Blob([json],{type:"application/json"}));
    const rp = await fetch("https://www.googleapis.com/upload/drive/v3/files/"+alvo.id+"?uploadType=multipart",{method:"PATCH",headers:{Authorization:"Bearer "+_gdriveToken},body:form});
    if(!rp.ok) throw new Error("Falha ao atualizar o arquivo (HTTP "+rp.status+")");
    gdriveBackupAtendimento(atendimento);
    return {salvo:true, id:alvo.id, name:alvo.name};
  }

  if(sobrepor !== "novo") {
    // Verificar se existe arquivo do mesmo paciente (por CPF, não por nome)
    const existentes = await gdriveListarArquivos(folderId, atendimento.cpf);
    if(existentes.length > 0 && sobrepor !== true) {
      // Retornar info para o componente decidir
      return {precisaConfirmar: true, existentes, folderId, atendimento};
    }
    if(sobrepor === true && existentes.length > 0) {
      // Atualizar o primeiro encontrado
      const fileId = existentes[0].id;
      await gdriveCopiarParaBackup(fileId, existentes[0].name, true);
      const form = new FormData();
      form.append("metadata",new Blob([JSON.stringify({name:existentes[0].name})],{type:"application/json"}));
      form.append("file",new Blob([json],{type:"application/json"}));
      const rp = await fetch("https://www.googleapis.com/upload/drive/v3/files/"+fileId+"?uploadType=multipart",{method:"PATCH",headers:{Authorization:"Bearer "+_gdriveToken},body:form});
      if(!rp.ok) throw new Error("Falha ao atualizar o arquivo (HTTP "+rp.status+")");
      gdriveBackupAtendimento(atendimento);
      return {salvo:true, id:fileId, name:existentes[0].name};
    }
  }

  const nome = nomeBase+"_"+atendimento.id+".json";
  const metadata = {name:nome,mimeType:"application/json",parents:[folderId]};
  const form = new FormData();
  form.append("metadata",new Blob([JSON.stringify(metadata)],{type:"application/json"}));
  form.append("file",new Blob([json],{type:"application/json"}));
  const rc = await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart",{method:"POST",headers:{Authorization:"Bearer "+_gdriveToken},body:form});
  const criadoJson = await rc.json();
  if(!rc.ok || !criadoJson.id) throw new Error("Falha ao criar o arquivo (HTTP "+rc.status+")");
  gdriveBackupAtendimento(atendimento);
  return {salvo:true, id:criadoJson.id, name:nome, criado:true};
}

async function gdriveListarTodos() {
  if(!_gdriveToken) throw new Error("Nao autenticado");
  const folderId = await gdriveGetFolder();
  let all = [], pageToken = "";
  do {
    const url = "https://www.googleapis.com/drive/v3/files?q=%27"+folderId+"%27+in+parents+and+trashed%3Dfalse&fields=files(id,name,modifiedTime,createdTime,size),nextPageToken&pageSize=100"+(pageToken?"&pageToken="+pageToken:"");
    const res = await fetch(url, {headers:{Authorization:"Bearer "+_gdriveToken}});
    if(res.status===401) { _gdriveToken=null; notifyDriveLogin(); throw new Error("Sessão do Google expirou — entre novamente."); }
    const d = await res.json();
    if(d.files) all = all.concat(d.files);
    pageToken = d.nextPageToken || "";
  } while(pageToken);
  // Sem ordenação forçada aqui — quem chama decide (Nome A-Z ou Mais recentes).
  return all;
}

async function gdriveCarregarArquivo(fileId) {
  if(!_gdriveToken) throw new Error("Nao autenticado");
  const res = await fetch("https://www.googleapis.com/drive/v3/files/"+fileId+"?alt=media", {headers:{Authorization:"Bearer "+_gdriveToken}});
  return await res.json();
}

function DrivePastaModal({onClose, onCarregar}) {
  const [baixandoBackup, setBaixandoBackup] = React.useState("");
  const [arquivos, setArquivos] = React.useState(null);
  const [erro, setErro] = React.useState(null);
  const [carregando, setCarregando] = React.useState(null);
  const [filtro, setFiltro] = React.useState("");
  const [selecionados, setSelecionados] = React.useState(new Set());
  const [excluindo, setExcluindo] = React.useState(false);
  const [ordenacao, setOrdenacao] = React.useState("recentes"); // "recentes" | "nome"
  const [confirmandoExclusao, setConfirmandoExclusao] = React.useState(null); // {ids:[...]} | null
  React.useEffect(()=>{ _gdriveFolderId=null; gdriveListarTodos().then(setArquivos).catch(e=>setErro(e.message)); },[]);
  React.useEffect(()=>{ const unsub = onDriveDataChanged(()=>{ gdriveListarTodos().then(setArquivos).catch(e=>setErro(e.message)); }); return unsub; },[]);
  const extrairNome = (fn) => { const m = fn.replace(/\.json$/,"").replace(/^integra_/,"").replace(/^(\d+|semcpf)_/,"").replace(/_[a-f0-9-]+$/,"").replace(/_/g," "); return m.charAt(0).toUpperCase()+m.slice(1); };
  const fmtData = (iso) => { if(!iso) return ""; const d = new Date(iso); return d.toLocaleDateString("pt-BR")+" "+d.toLocaleTimeString("pt-BR",{hour:"2-digit",minute:"2-digit"}); };
  const carregar = async (arq) => { setCarregando(arq.id); try { const dados = await gdriveCarregarArquivo(arq.id); onCarregar(dados, arq); onClose(); } catch(e) { setErro("Erro: "+e.message); setCarregando(null); } };
  const toggleSel = (id) => { setSelecionados(prev => { const n = new Set(prev); if(n.has(id)) n.delete(id); else n.add(id); return n; }); };
  const selTodos = () => { if(selecionados.size===filtrados.length) setSelecionados(new Set()); else setSelecionados(new Set(filtrados.map(a=>a.id))); };
  const executarExclusao = async (ids) => {
    setExcluindo(true); setErro(null);
    try {
      for(const id of ids) { await fetch("https://www.googleapis.com/drive/v3/files/"+id,{method:"DELETE",headers:{Authorization:"Bearer "+_gdriveToken}}); }
      setSelecionados(new Set());
      const novos = await gdriveListarTodos();
      setArquivos(novos);
    } catch(e) { setErro("Erro ao excluir: "+e.message); }
    setExcluindo(false);
    setConfirmandoExclusao(null);
  };
  const excluirSelecionados = () => {
    if(!selecionados.size) return;
    setConfirmandoExclusao({ids:Array.from(selecionados)});
  };
  const excluirUnico = (id) => {
    setConfirmandoExclusao({ids:[id]});
  };
  const filtrados = arquivos ? arquivos.filter(a => !filtro || semAcento(extrairNome(a.name)).includes(semAcento(filtro)))
    .sort((a,b) => ordenacao==="nome" ? extrairNome(a.name).localeCompare(extrairNome(b.name),"pt-BR") : (b.createdTime||b.modifiedTime||"").localeCompare(a.createdTime||a.modifiedTime||"")) : [];
  return (
    <div style={{position:"fixed",top:0,left:0,right:0,bottom:0,background:"rgba(0,0,0,0.5)",zIndex:700,display:"flex",alignItems:"center",justifyContent:"center",padding:16}}>
      {confirmandoExclusao && <ModalConfirmarExclusao qtd={confirmandoExclusao.ids.length} onConfirmar={()=>executarExclusao(confirmandoExclusao.ids)} onCancelar={()=>setConfirmandoExclusao(null)}/>}
      <div style={{background:"#fff",borderRadius:8,maxWidth:520,width:"100%",maxHeight:"85vh",display:"flex",flexDirection:"column",boxShadow:"0 8px 32px rgba(0,0,0,0.3)"}}>
        <div style={{padding:"18px 22px 14px",borderBottom:"1px solid "+BORDER,display:"flex",alignItems:"center",justifyContent:"space-between"}}>
          <div>
            <div style={{fontSize:14,fontWeight:700,color:GOLD_DARK}}>Pasta Google Drive</div>
            <div style={{fontSize:10,color:"#9A8060",marginTop:2}}>Íntegra Clínica — Atendimentos{arquivos?" — "+arquivos.length+" arquivo(s)":""}</div>
          </div>
          <div onClick={onClose} style={{cursor:"pointer",fontSize:18,color:"#9A8060",padding:"4px 8px"}}>X</div>
        </div>
        <div style={{padding:"10px 22px 8px",display:"flex",gap:8,alignItems:"center"}}>
          <input value={filtro} onChange={e=>setFiltro(e.target.value)} placeholder="Buscar paciente..." style={{flex:1,padding:"8px 12px",border:"1px solid "+BORDER,borderRadius:4,fontSize:12,outline:"none",boxSizing:"border-box"}}/>
          {filtrados.length>0&&<div onClick={selTodos} style={{padding:"6px 10px",border:"1px solid "+BORDER,borderRadius:3,cursor:"pointer",fontSize:9,color:selecionados.size===filtrados.length?GOLD_DARK:"#9A8060",fontWeight:600,whiteSpace:"nowrap"}}>{selecionados.size===filtrados.length?"Desmarcar":"Selecionar tudo"}</div>}
        </div>
        <div style={{padding:"0 22px 8px",display:"flex",gap:6}}>
          <div onClick={()=>setOrdenacao("nome")} style={{padding:"3px 10px",borderRadius:20,fontSize:9,fontWeight:700,cursor:"pointer",border:"1px solid "+(ordenacao==="nome"?GOLD_DARK:BORDER),background:ordenacao==="nome"?GOLD_DARK:"#fff",color:ordenacao==="nome"?"#fff":"#9A8060"}}>Nome (A-Z)</div>
          <div onClick={()=>setOrdenacao("recentes")} style={{padding:"3px 10px",borderRadius:20,fontSize:9,fontWeight:700,cursor:"pointer",border:"1px solid "+(ordenacao==="recentes"?GOLD_DARK:BORDER),background:ordenacao==="recentes"?GOLD_DARK:"#fff",color:ordenacao==="recentes"?"#fff":"#9A8060"}}>Mais recentes</div>
          <div onClick={baixandoBackup?undefined:()=>executarBackupCompleto(setBaixandoBackup)} title="Baixa para o seu computador uma cópia de todos os pacientes e do histórico do Prontuário" style={{marginLeft:"auto",padding:"3px 10px",borderRadius:20,fontSize:9,fontWeight:700,cursor:baixandoBackup?"default":"pointer",border:"1px solid "+GOLD,background:"#fff",color:GOLD_DARK,whiteSpace:"nowrap"}}>{baixandoBackup||"⬇ Backup"}</div>
        </div>
        {selecionados.size>0&&<div style={{padding:"6px 22px",display:"flex",alignItems:"center",gap:8,background:"#FFF0F0",borderBottom:"1px solid #E57373"}}>
          <span style={{fontSize:11,color:"#C62828",flex:1}}>{selecionados.size} selecionado(s)</span>
          <div onClick={excluirSelecionados} style={{padding:"5px 12px",background:"#C62828",color:"#fff",borderRadius:3,cursor:excluindo?"default":"pointer",fontSize:10,fontWeight:600,opacity:excluindo?0.6:1}}>{excluindo?"Excluindo...":"🗑 Excluir selecionados"}</div>
          <div onClick={()=>setSelecionados(new Set())} style={{padding:"5px 8px",border:"1px solid "+BORDER,borderRadius:3,cursor:"pointer",fontSize:10,color:"#9A8060"}}>✕</div>
        </div>}
        <div style={{flex:1,overflow:"auto",padding:"0 22px 16px"}}>
          {erro&&<div style={{fontSize:11,color:"#C62828",padding:10}}>{erro}</div>}
          {!arquivos&&!erro&&<div style={{textAlign:"center",padding:30,color:"#9A8060",fontSize:12}}>Carregando arquivos...</div>}
          {arquivos&&filtrados.length===0&&<div style={{textAlign:"center",padding:30,color:"#9A8060",fontSize:12}}>Nenhum arquivo encontrado</div>}
          {filtrados.map(arq=>{const sel=selecionados.has(arq.id);return(<div key={arq.id} style={{display:"flex",alignItems:"center",gap:10,padding:"10px 0",borderBottom:"1px solid "+BORDER,background:sel?"#FFF8F0":"transparent"}}>
            <div onClick={()=>toggleSel(arq.id)} style={{width:20,height:20,borderRadius:3,border:"2px solid "+(sel?GOLD_DARK:BORDER),background:sel?GOLD:"#fff",display:"flex",alignItems:"center",justifyContent:"center",cursor:"pointer",flexShrink:0}}>{sel&&<span style={{fontSize:10,color:"#fff",fontWeight:900}}>✓</span>}</div>
            <div onClick={()=>carregar(arq)} style={{flex:1,minWidth:0,cursor:"pointer"}}>
              <div style={{fontSize:12,fontWeight:600,color:"#5C4A2A",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{extrairNome(arq.name)}</div>
              <div style={{fontSize:9,color:"#9A8060",marginTop:2}}>{fmtData(arq.modifiedTime)}</div>
            </div>
            <div onClick={()=>excluirUnico(arq.id)} style={{padding:"5px 10px",background:"#fff",border:"1px solid #E57373",borderRadius:3,cursor:"pointer",fontSize:10,color:"#C62828",flexShrink:0}}>🗑</div>
          </div>);})}
        </div>
      </div>
    </div>
  );
}

function DriveSync({relatorio, onCarregar}) {
  const logado = useDriveLogado();
  const [salvando, setSalvando] = React.useState(false);
  const [msgDrive, setMsgDrive] = React.useState(null);
  const [modalDrive, setModalDrive] = React.useState(null); // {onSobrepor, onDuplicar}
  const [showPasta, setShowPasta] = React.useState(false);

  const login = async () => {
    // Se estiver em URL de preview, redirecionar para URL principal
    if(!window.location.hostname.includes("integra-clinica") &&
       window.location.hostname !== "localhost") {
      const redirect = GDRIVE_ORIGIN + window.location.pathname;
      window.location.href = redirect;
      return;
    }
    setMsgDrive({tipo:"ok",texto:"Carregando..."});
    try {
      await gdriveEnsureScript();
      await gdriveLogin();
      notifyDriveLogin();
      setMsgDrive({tipo:"ok",texto:"Conectado ao Drive"});
      setTimeout(()=>setMsgDrive(null),3000);
    } catch(e) {
      const msg = e&&e.message?e.message:"verifique popup bloqueado";
      const isAccess = msg.includes("access_denied")||msg.includes("cancelado")||msg.includes("popup");
      setMsgDrive({tipo:"erro",texto:isAccess?"Use uma conta autorizada: integratrindade@gmail.com, arthurarioli@hotmail.com ou arthurfloripa.aac@gmail.com":"Erro: "+msg});
    }
  };

  const salvar = async (opcao) => {
    if(!relatorio) return;
    setSalvando(true);
    try {
      const res = await gdriveSalvarAtendimento(relatorio, opcao);
      if(res && res.precisaConfirmar) {
        setSalvando(false);
        setModalDrive({
          onSobrepor: async () => { setModalDrive(null); await salvar(true); },
          onDuplicar: async () => { setModalDrive(null); await salvar("novo"); },
          onCancelar: () => setModalDrive(null),
        });
        return;
      }
      setMsgDrive({tipo:"ok",texto:"✓ Salvo no Google Drive"});
      setTimeout(()=>setMsgDrive(null),3000);
      notifyDriveDataChanged();
    } catch(e) {
      setMsgDrive({tipo:"erro",texto:"Erro: "+e.message});
    }
    setSalvando(false);
  };

  return (
    <div className="no-print" style={{marginTop:10}}>
      {/* Modal sobrepor/duplicar/cancelar */}
      {modalDrive&&(
        <div style={{position:"fixed",top:0,left:0,right:0,bottom:0,background:"rgba(0,0,0,0.5)",zIndex:600,display:"flex",alignItems:"center",justifyContent:"center"}}>
          <div style={{background:"#fff",borderRadius:8,padding:28,maxWidth:360,width:"90%",boxShadow:"0 8px 32px rgba(0,0,0,0.3)"}}>
            <div style={{fontSize:14,fontWeight:700,color:GOLD_DARK,marginBottom:8}}>Arquivo já existe no Drive</div>
            <div style={{fontSize:12,color:"#5C4A2A",marginBottom:20,lineHeight:1.6}}>
              Já existe um arquivo para <strong>{relatorio?.paciente||"este paciente"}</strong> no Google Drive. O que deseja fazer?
            </div>
            <div style={{display:"flex",flexDirection:"column",gap:8}}>
              <div onClick={modalDrive.onSobrepor} style={{padding:"11px 16px",background:GOLD_DARK,color:"#fff",borderRadius:4,cursor:"pointer",fontSize:12,fontWeight:700,textAlign:"center"}}>
                Sobrepor arquivo existente
              </div>
              <div onClick={modalDrive.onDuplicar} style={{padding:"11px 16px",background:"#fff",color:GOLD_DARK,border:"1px solid "+GOLD,borderRadius:4,cursor:"pointer",fontSize:12,fontWeight:600,textAlign:"center"}}>
                Duplicar (salvar como cópia)
              </div>
              <div onClick={modalDrive.onCancelar} style={{padding:"11px 16px",background:"#fff",color:"#9A8060",border:"1px solid "+BORDER,borderRadius:4,cursor:"pointer",fontSize:12,textAlign:"center"}}>
                Cancelar
              </div>
            </div>
          </div>
        </div>
      )}
      {!logado ? (
        <div onClick={login} style={{
          display:"flex",alignItems:"center",gap:8,padding:"8px 16px",
          background:"#fff",border:"1px solid #dadce0",borderRadius:4,
          cursor:"pointer",fontSize:12,fontWeight:600,color:"#3c4043",
          boxShadow:"0 1px 3px rgba(0,0,0,0.12)",width:"fit-content",
        }}>
          <svg width="16" height="16" viewBox="0 0 48 48"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>
          Conectar ao Google Drive
        </div>
      ) : (
        <div style={{display:"flex",gap:8,alignItems:"center"}}>
          <div onClick={salvar} style={{
            display:"flex",alignItems:"center",gap:6,padding:"7px 14px",
            background:salvando?"#e8f5e9":"#fff",border:"1px solid #34A853",
            borderRadius:4,cursor:salvando?"default":"pointer",fontSize:11,fontWeight:600,color:"#1e7e34",
          }}>
            {salvando?"⏳ Salvando...":"☁ Salvar no Drive"}
          </div>
          <div onClick={()=>setShowPasta(true)} style={{
            display:"flex",alignItems:"center",gap:6,padding:"7px 14px",
            background:"#fff",border:"1px solid "+GOLD,
            borderRadius:4,cursor:"pointer",fontSize:11,fontWeight:600,color:GOLD_DARK,
          }}>
            ☁ Arquivo de pacientes em nuvem
          </div>
          <div onClick={async()=>{_gdriveFolderId=null;try{await gdriveLogin(true);}catch(e){notifyDriveLogin();}}} style={{fontSize:10,color:GOLD_DARK,cursor:"pointer",padding:"4px 10px",border:"1px solid "+GOLD,borderRadius:20}}>Trocar conta</div>
          <div onClick={()=>{_gdriveToken=null;_gdriveFolderId=null;notifyDriveLogin();setShowPasta(false);}} style={{fontSize:10,color:"#9A8060",cursor:"pointer"}}>Desconectar</div>
        </div>
      )}
      {msgDrive&&<div style={{fontSize:10,marginTop:5,color:msgDrive.tipo==="ok"?"#1e7e34":"#C62828"}}>{msgDrive.texto}</div>}
      {showPasta&&<DrivePastaModal onClose={()=>setShowPasta(false)} onCarregar={onCarregar}/>}
    </div>
  );
}


// ─── CONFIGURAÇÕES PADRÃO ────────────────────────────
const CONFIG_KEY = "integra_configs_v1";

function loadConfigs() {
  try { return JSON.parse(localStorage.getItem(CONFIG_KEY)||"{}"); } catch(e){ return {}; }
}
function saveConfigs(c) {
  try { localStorage.setItem(CONFIG_KEY, JSON.stringify(c)); } catch(e){}
}

function Configs({onClose}) {
  const [cfg, setCfg] = React.useState(loadConfigs);
  const set = (k,v) => { const n={...cfg,[k]:v}; setCfg(n); saveConfigs(n); };

  return (
    <div style={{position:"fixed",top:0,left:0,right:0,bottom:0,background:"rgba(0,0,0,0.5)",zIndex:500,display:"flex",alignItems:"center",justifyContent:"center"}} onClick={onClose}>
      <div onClick={e=>e.stopPropagation()} style={{background:"#fff",borderRadius:8,padding:24,maxWidth:400,width:"90%",maxHeight:"80vh",overflowY:"auto",boxShadow:"0 8px 32px rgba(0,0,0,0.3)"}}>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:20}}>
          <span style={{fontSize:14,fontWeight:700,color:GOLD_DARK,letterSpacing:1}}>Configurações Padrão</span>
          <span onClick={onClose} style={{cursor:"pointer",color:"#9A8060",fontSize:18}}>✕</span>
        </div>

        {/* Plano PagBank padrão */}
        <div style={{marginBottom:16}}>
          <div style={{fontSize:9,letterSpacing:2,textTransform:"uppercase",color:GOLD_DARK,fontWeight:700,marginBottom:8}}>Plano PagBank padrão</div>
          <div style={{display:"flex",gap:8}}>
            {[["hora","Na hora"],["dias14","14 dias"]].map(([k,l])=>(
              <div key={k} onClick={()=>set("plano",k)} style={{flex:1,padding:"8px 12px",borderRadius:3,cursor:"pointer",border:"2px solid "+(cfg.plano===k?GOLD_DARK:BORDER),background:cfg.plano===k?GOLD_PALE:"#fff",fontSize:11,fontWeight:cfg.plano===k?700:400,color:cfg.plano===k?GOLD_DARK:"#5C4A2A",textAlign:"center"}}>{l}</div>
            ))}
          </div>
        </div>

        {/* Quem paga juros padrão */}
        <div style={{marginBottom:16}}>
          <div style={{fontSize:9,letterSpacing:2,textTransform:"uppercase",color:GOLD_DARK,fontWeight:700,marginBottom:8}}>Juros pagos por (padrão)</div>
          <div style={{display:"flex",gap:8}}>
            {[["comprador","Paciente"],["vendedor","Clínica"]].map(([k,l])=>(
              <div key={k} onClick={()=>set("quemPaga",k)} style={{flex:1,padding:"8px 12px",borderRadius:3,cursor:"pointer",border:"2px solid "+(cfg.quemPaga===k?GOLD_DARK:BORDER),background:cfg.quemPaga===k?GOLD_PALE:"#fff",fontSize:11,fontWeight:cfg.quemPaga===k?700:400,color:cfg.quemPaga===k?GOLD_DARK:"#5C4A2A",textAlign:"center"}}>{l}</div>
            ))}
          </div>
        </div>

        {/* Parcelas sem juros padrão */}
        <div style={{marginBottom:16}}>
          <div style={{fontSize:9,letterSpacing:2,textTransform:"uppercase",color:GOLD_DARK,fontWeight:700,marginBottom:8}}>Parcelas sem juros padrão</div>
          <div style={{display:"flex",gap:6,flexWrap:"wrap"}}>
            {[0,1,2,3,4,5,6].map(n=>(
              <div key={n} onClick={()=>set("parcelasIsentas",String(n))} style={{width:36,height:36,borderRadius:"50%",display:"flex",alignItems:"center",justifyContent:"center",border:"2px solid "+((cfg.parcelasIsentas||"3")===String(n)?GOLD_DARK:BORDER),background:(cfg.parcelasIsentas||"3")===String(n)?GOLD:"#fff",color:(cfg.parcelasIsentas||"3")===String(n)?"#fff":"#5C4A2A",fontSize:11,cursor:"pointer"}}>{n}</div>
            ))}
          </div>
        </div>

        {/* Desconto padrão */}
        <div style={{marginBottom:16}}>
          <div style={{fontSize:9,letterSpacing:2,textTransform:"uppercase",color:GOLD_DARK,fontWeight:700,marginBottom:8}}>Desconto à vista padrão (%)</div>
          <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
            {[0,5,10,15,20].map(n=>(
              <div key={n} onClick={()=>set("descontoPadrao",n)} style={{padding:"6px 14px",borderRadius:20,cursor:"pointer",border:"1.5px solid "+((cfg.descontoPadrao||0)===n?GOLD_DARK:BORDER),background:(cfg.descontoPadrao||0)===n?GOLD_PALE:"#fff",fontSize:11,fontWeight:(cfg.descontoPadrao||0)===n?700:400,color:(cfg.descontoPadrao||0)===n?GOLD_DARK:"#5C4A2A"}}>{n}%</div>
            ))}
          </div>
        </div>

        <div style={{marginTop:20,padding:"10px 14px",background:GOLD_PALE,border:"1px solid "+GOLD,borderRadius:3,fontSize:11,color:GOLD_DARK}}>
          ✓ Configurações salvas automaticamente
        </div>
      </div>
    </div>
  );
}


// ─── MINI ORÇAMENTO POR PROCEDIMENTO — Calculadora Completa ─────
function MiniOrcamento({valor, procNome, propostaInicial, onSave, onClose}) {
  const cfg = loadConfigs();
  const init = propostaInicial || {};
  // Sempre usar o valor atual do procedimento como base
  const valorStr = valor > 0 ? String(valor) : (init.vb||"0");
  const [p3mini, setP3mini] = React.useState({
    vb: valorStr,
    ds: init.ds||cfg.descontoPadrao||0,
    dc: init.dc||"", fc: init.fc||[], fa: null,
    bm: init.bm||"avista", bp: init.bp||"6",
    bj: init.bj||"sem_juros", bi: "3", ci: cfg.parcelasIsentas||"0",
    cp: null, tb: "calc",
    entrada: init.entrada||false,
    entradaTipo: init.entradaTipo||"pct",
    entradaVal: init.entradaVal||"30",
    saldoTipo: init.saldoTipo||"parcelado",
    ct: init.ct===true?true:false, bt: init.bt===true?true:false,
    bpSel: init.bpSel||"", cpSel: init.cpSel||"",
    quemPaga: init.quemPaga||cfg.quemPaga||"comprador",
    plano: init.plano||cfg.plano||"hora",
    boletoComDesconto: init.boletoComDesconto||false,
  });
  const sp = (k,v) => setP3mini(prev=>({...prev,[k]:v}));

  return (
    <div style={{position:"fixed",top:0,left:0,right:0,bottom:0,background:"rgba(0,0,0,0.6)",zIndex:500,display:"flex",alignItems:"center",justifyContent:"center",padding:16}} onClick={onClose}>
      <div onClick={e=>e.stopPropagation()} style={{background:CREAM,borderRadius:8,width:"100%",maxWidth:540,maxHeight:"90vh",overflowY:"auto",boxShadow:"0 8px 40px rgba(0,0,0,0.4)",display:"flex",flexDirection:"column"}}>
        {/* Header */}
        <div style={{background:"#3D1F4E",padding:"14px 20px",display:"flex",alignItems:"center",justifyContent:"space-between",borderRadius:"8px 8px 0 0",flexShrink:0}}>
          <div>
            <div style={{fontSize:10,letterSpacing:2,textTransform:"uppercase",color:GOLD_LIGHT,marginBottom:2}}>Formas de Pagamento</div>
            <div style={{fontSize:13,fontWeight:700,color:"#fff"}}>{procNome}</div>
          </div>
          <span onClick={onClose} style={{cursor:"pointer",color:"#9A8060",fontSize:20,lineHeight:1}}>✕</span>
        </div>
        {/* Calculadora completa */}
        <div style={{overflowY:"auto",flex:1}}>
          <P3
            vb={p3mini.vb} setVb={v=>sp("vb",v)}
            ds={p3mini.ds} setDs={v=>sp("ds",v)}
            dc={p3mini.dc} setDc={v=>sp("dc",v)}
            fc={p3mini.fc} setFc={v=>sp("fc",v)}
            fa={p3mini.fa} setFa={v=>sp("fa",v)}
            bm={p3mini.bm} setBm={v=>sp("bm",v)}
            bp={p3mini.bp} setBp={v=>sp("bp",v)}
            bj={p3mini.bj} setBj={v=>sp("bj",v)}
            bi={p3mini.bi} setBi={v=>sp("bi",v)}
            ci={p3mini.ci} setCi={v=>sp("ci",v)}
            cp={p3mini.cp} setCp={v=>sp("cp",v)}
            tb={p3mini.tb} setTb={v=>sp("tb",v)}
            entrada={p3mini.entrada} setEntrada={v=>sp("entrada",v)}
            entradaTipo={p3mini.entradaTipo} setEntradaTipo={v=>sp("entradaTipo",v)}
            entradaVal={p3mini.entradaVal} setEntradaVal={v=>sp("entradaVal",v)}
            saldoTipo={p3mini.saldoTipo} setSaldoTipo={v=>sp("saldoTipo",v)}
            ct={p3mini.ct} setCt={v=>sp("ct",v)}
            bt={p3mini.bt} setBt={v=>sp("bt",v)}
            planoExterno={p3mini.plano} setPlanoExterno={v=>sp("plano",v)}
            p3QuemPaga={p3mini.quemPaga} setP3QuemPaga={v=>sp("quemPaga",v)}
            boletoComDesconto={p3mini.boletoComDesconto} setBoletoComDesconto={v=>sp("boletoComDesconto",v)}
            bpSel={p3mini.bpSel||""} setBpSel={v=>sp("bpSel",v)}
            cpSel={p3mini.cpSel||""} setCpSel={v=>sp("cpSel",v)}
          />
        </div>
        {/* Botões */}
        <div style={{padding:"12px 16px",borderTop:"1px solid "+BORDER,display:"flex",gap:8,flexShrink:0,background:"#fff"}}>
          <div onClick={()=>onSave({...p3mini, _procNome:procNome})} style={{flex:1,padding:"11px",background:GOLD_DARK,color:"#fff",borderRadius:4,cursor:"pointer",fontSize:12,fontWeight:700,textAlign:"center"}}>
            ✓ Salvar proposta
          </div>
          <div onClick={onClose} style={{padding:"11px 16px",border:"1px solid "+BORDER,borderRadius:4,cursor:"pointer",fontSize:12,color:"#9A8060",textAlign:"center"}}>
            Cancelar
          </div>
        </div>
      </div>
    </div>
  );
}


function loadPersisted(key, fallback) {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch(e) { return fallback; }
}
function savePersisted(key, val) {
  try { localStorage.setItem(key, JSON.stringify(val)); } catch(e) {}
}

// ─── AUTO-SYNC DRIVE ──────────────────────────────
let _lastSyncHash = "";
let _driveFileId = null;
let _driveFileName = null;
let _driveFileCpf = "";        // CPF (só dígitos) de quem é o arquivo vinculado
let _driveFileNome = "";       // nome do paciente (minúsculo) gravado nesse arquivo
let _driveFileCriado = false;  // true = arquivo criado nesta sessão (e não aberto de antes)
let _driveFileRenomear = false;
const _ultimoBackupPorArquivo = {};

// Vincula (ou desvincula) o arquivo do Drive que o salvamento automático pode atualizar.
function driveVincular(arq, p1, criado) {
  _driveFileId = arq ? arq.id : null;
  _driveFileName = arq ? arq.name : null;
  _driveFileCpf = arq ? ((p1&&p1.cpf)||"").replace(/\D/g,"") : "";
  _driveFileNome = arq ? ((p1&&p1.nome)||"").trim().toLowerCase() : "";
  _driveFileCriado = !!criado;
  _driveFileRenomear = false;
}
function driveDesvincular() { driveVincular(null,null,false); _lastSyncHash = ""; }

// O arquivo vinculado só vale para o paciente aberto se o dono conferir.
function driveVerificarVinculo(p1) {
  if(!_driveFileId) return "sem_arquivo";
  const cpf = (p1.cpf||"").replace(/\D/g,"");
  const nome = (p1.nome||"").trim().toLowerCase();
  if(cpf && cpf===_driveFileCpf) return "ok";
  if(cpf && !_driveFileCpf) return (_driveFileCriado || (_driveFileNome && _driveFileNome===nome)) ? "adotar" : "conflito";
  if(!cpf && !_driveFileCpf) return (_driveFileCriado || _driveFileNome===nome) ? "ok" : "conflito";
  return "conflito";
}
function driveArquivoDoPaciente(p1) {
  const v = driveVerificarVinculo(p1);
  return (v==="ok") ? {id:_driveFileId, name:_driveFileName} : null;
}
function nomeArquivoPaciente(cpfDigits, nome, nomeAnterior) {
  const m = (nomeAnterior||"").match(/_(\d+)\.json$/);
  const sufixo = m ? m[1] : String(Date.now());
  return "integra_"+(cpfDigits||"semcpf")+"_"+(nome||"p").replace(/[\/\\:*?"<>|]/g,"_")+"_"+sufixo+".json";
}

// Telas 2, 3 e 4 "em branco" (mesma base do botão "+ Novo").
function p2EmBranco() { return {...p2Initial, achados: getAchadosInicial()}; }
function p3EmBranco(prev) {
  const manter = {};
  ["ds","ci","quemPaga","plano"].forEach(k=>{ if(prev && prev[k]!==undefined) manter[k]=prev[k]; });
  return {...p3Initial, ...manter};
}
function p4EmBranco(prev) {
  return {...p4Initial, procsBase:(prev&&prev.procsBase)||null, customProcs:((prev&&prev.customProcs)||[]).map(c=>({...c,ativo:false,dentes:[],obs:"",subtopics:[],proposta:null,valoresDente:{}}))};
}

// Monta o estado COMPLETO de um paciente salvo. Nada do paciente que estava aberto antes
// sobra: se o arquivo não tem alguma parte, ela vem em branco (não a do paciente anterior).
function estadoDoPacienteSalvo(dados, p3Atual, p4Atual) {
  const p1 = dados._p1
    ? {...p1Initial, ...dados._p1}
    : {...p1Initial, nome:dados.paciente||"", cpf:dados.cpf||"", telefone:dados.telefone||"", dataNasc:dados.dataNasc||"", responsavel:dados.responsavel||""};
  const p2 = dados._p2 ? sanitizeP2(dados._p2) : p2EmBranco();
  const p3 = dados._p3 ? {...p3Initial, ...dados._p3, ct:false, bt:false} : p3EmBranco(p3Atual);
  let p4;
  if(dados._p4) {
    const p4r = {...dados._p4};
    if(!p4r.procsBase) p4r.procsBase = PROC_BASE.map(p=>({...p}));
    if(!p4r.itens) p4r.itens = p4r.procsBase.map(p=>({id:p.id,ativo:false,valor:String(p.valorPadrao).replace(".",","),dentes:[],obs:"",subtopics:[],proposta:null,valoresDente:{}}));
    p4 = p4r;
  } else { p4 = p4EmBranco(p4Atual); }
  return {p1,p2,p3,p4};
}
function aplicarPacienteSalvo(dados, arq, set, atual) {
  const est = estadoDoPacienteSalvo(dados, atual&&atual.p3, atual&&atual.p4);
  set.p1(est.p1); set.p2(est.p2); set.p3(est.p3); set.p4(est.p4);
  driveVincular(arq, est.p1, false);
  _lastSyncHash = driveDataHash(est.p1, est.p2, est.p3, est.p4);
  return est;
}

// Cópia de segurança do arquivo ANTES de ele ser sobrescrito (cópia feita no próprio Drive,
// na pasta de Backup). No salvamento automático, no máximo uma a cada 30 minutos por arquivo.
async function gdriveCopiarParaBackup(fileId, nomeArquivo, forcar=false) {
  try {
    const agora = Date.now();
    if(!forcar && _ultimoBackupPorArquivo[fileId] && agora-_ultimoBackupPorArquivo[fileId] < 30*60*1000) return;
    _ultimoBackupPorArquivo[fileId] = agora;
    const pastaBackup = await gdriveGetBackupFolder();
    const base = (nomeArquivo||"integra").replace(/_\d+\.json$/,"").replace(/\.json$/,"");
    await fetch("https://www.googleapis.com/drive/v3/files/"+fileId+"/copy",{method:"POST",headers:{Authorization:"Bearer "+_gdriveToken,"Content-Type":"application/json"},body:JSON.stringify({name:base+"_"+agora+".json",parents:[pastaBackup]})});
  } catch(e) { console.error("Cópia de segurança falhou:", e); }
}

// Impressão digital do estado COMPLETO do paciente (cadastro, avaliação, calculadora e procedimentos).
// Antes só alguns campos eram observados, então edições pequenas (detalhes de um procedimento,
// textos, valores individuais) só eram gravadas quando outra coisa mudava. Campos que começam com
// "_" são só estado de tela (ex.: janela aberta) e não contam como mudança.
function estadoEstavel(v) {
  if(Array.isArray(v)) return v.map(estadoEstavel);
  if(v && typeof v==="object") {
    const o = {};
    Object.keys(v).filter(k=>k[0]!=="_").sort().forEach(k=>{ o[k] = estadoEstavel(v[k]); });
    return o;
  }
  return v;
}
function hashDeTexto(str) {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for(let i=0, ch; i<str.length; i++) {
    ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1>>>16), 2246822507) ^ Math.imul(h2 ^ (h2>>>13), 3266489909);
  h2 = Math.imul(h2 ^ (h2>>>16), 2246822507) ^ Math.imul(h1 ^ (h1>>>13), 3266489909);
  return (4294967296*(2097151&h2) + (h1>>>0)).toString(36) + "." + str.length;
}
function driveDataHash(p1,p2,p3,p4) {
  try { return hashDeTexto(JSON.stringify(estadoEstavel({p1:p1,p2:p2,p3:p3,p4:p4}))); }
  catch(e) { return "erro-"+Date.now(); }
}

function DriveAutoSync({p1,p2,p3,p4State,setP1,setP2,setP3,setP4State}) {
  const [status, setStatus] = React.useState("idle");
  const [lastSaved, setLastSaved] = React.useState(null);
  const [autoOn, setAutoOnState] = React.useState(()=>{
    try { const saved = localStorage.getItem("integra_autosave_on"); return saved===null ? true : saved==="true"; } catch(e) { return true; }
  });
  const setAutoOn = (v) => { setAutoOnState(v); try{localStorage.setItem("integra_autosave_on", v?"true":"false");}catch(e){} };
  const logado = useDriveLogado();
  // Menu flutuante recolhível (a escolha fica lembrada neste aparelho)
  const [recolhido, setRecolhidoState] = React.useState(()=>{ try{ return localStorage.getItem("integra_menu_recolhido")==="true"; }catch(e){ return false; } });
  const setRecolhido = (v) => { setRecolhidoState(v); try{localStorage.setItem("integra_menu_recolhido", v?"true":"false");}catch(e){} };

  const temDados = p1.nome && p1.nome !== "João da Silva" && p1.nome.trim().length > 2;
  const [aviso, setAviso] = React.useState("");

  const salvarNoDrive = React.useCallback(async (forcar=false) => {
    if(!_gdriveToken || !temDados) return;
    const hash = driveDataHash(p1,p2,p3,p4State);
    if(!forcar && hash === _lastSyncHash) return;
    setStatus("saving");
    try {
      const folderId = await gdriveGetFolder();
      const cpfDigits = (p1.cpf||"").replace(/\D/g,"");
      const nomeAtual = (p1.nome||"").trim().toLowerCase();

      // REGRA DE OURO: o salvamento automático só escreve em (a) um arquivo que o usuário abriu
      // nesta sessão ou (b) um arquivo que ele mesmo criou nesta sessão — e só depois de
      // conferir que o arquivo é do paciente que está aberto. Nunca escolhe um arquivo "por palpite".
      const vinculo = driveVerificarVinculo(p1);
      if(vinculo==="conflito") {
        setStatus("conflict");
        setAviso("Este paciente não corresponde ao arquivo aberto (CPF ou nome diferente). Salvamento automático pausado para não sobrescrever o cadastro de outra pessoa — use o botão Salvar do topo para decidir.");
        return;
      }
      if(vinculo==="adotar") {
        // CPF acabou de ser preenchido num cadastro que já tem arquivo: só segue se nenhum OUTRO arquivo usa esse CPF.
        const outros = (await gdriveListarArquivos(folderId, p1.cpf)).filter(x=>x.id!==_driveFileId);
        if(outros.length>0) {
          setStatus("conflict");
          setAviso("Já existe outro arquivo salvo com este CPF. Salvamento automático pausado — abra o paciente pela lista ☁ Pacientes ou use o botão Salvar do topo para decidir.");
          return;
        }
        _driveFileCpf = cpfDigits; _driveFileRenomear = true;
      }
      if(!_driveFileId && cpfDigits) {
        const existentes = await gdriveListarArquivos(folderId, p1.cpf);
        if(existentes.length>0) {
          setStatus("conflict");
          setAviso("Já existe um arquivo salvo com este CPF. Para não sobrescrever, o salvamento automático foi pausado — abra o paciente pela lista ☁ Pacientes ou use o botão Salvar do topo para decidir.");
          return;
        }
      }

      const atendimento = {
        id: _driveFileId ? undefined : Date.now(),
        data: new Date().toISOString(),
        paciente: p1.nome||"Sem nome",
        cpf: p1.cpf||"",
        telefone: p1.telefone||"",
        dataNasc: p1.dataNasc||"",
        responsavel: p1.responsavel||"",
        dataConsulta: p1.dataConsulta||new Date().toISOString().slice(0,10),
        valorTotal: parseFloat(p3.vb)||0,
        _p1:p1, _p2:p2, _p3:p3, _p4:p4State,
      };
      const json = JSON.stringify(atendimento,null,2);
      if(_driveFileId) {
        const nomeArquivo = _driveFileRenomear ? nomeArquivoPaciente(cpfDigits, p1.nome, _driveFileName) : _driveFileName;
        await gdriveCopiarParaBackup(_driveFileId, _driveFileName); // guarda a versão anterior antes de sobrescrever
        const form = new FormData();
        form.append("metadata",new Blob([JSON.stringify({name:nomeArquivo})],{type:"application/json"}));
        form.append("file",new Blob([json],{type:"application/json"}));
        const rp = await fetch("https://www.googleapis.com/upload/drive/v3/files/"+_driveFileId+"?uploadType=multipart",{method:"PATCH",headers:{Authorization:"Bearer "+_gdriveToken},body:form});
        if(!rp.ok) throw new Error("HTTP "+rp.status);
        _driveFileName = nomeArquivo; _driveFileRenomear = false;
        if(_driveFileCriado) _driveFileNome = nomeAtual;
      } else {
        const nome = nomeArquivoPaciente(cpfDigits, p1.nome, null);
        const metadata = {name:nome,mimeType:"application/json",parents:[folderId]};
        const form = new FormData();
        form.append("metadata",new Blob([JSON.stringify(metadata)],{type:"application/json"}));
        form.append("file",new Blob([json],{type:"application/json"}));
        const r = await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart",{method:"POST",headers:{Authorization:"Bearer "+_gdriveToken},body:form});
        const created = await r.json();
        if(!r.ok || !created.id) throw new Error("HTTP "+r.status);
        driveVincular({id:created.id,name:nome}, p1, true);
      }
      _lastSyncHash = hash;
      setAviso("");
      setLastSaved(new Date());
      setStatus("saved");
    } catch(e) {
      console.error("AutoSync erro:",e);
      setStatus("error");
    }
  },[p1,p2,p3,p4State,temDados]);

  React.useEffect(()=>{
    if(!autoOn || !logado || !temDados) return;
    const iv = setInterval(()=>salvarNoDrive(), 30000);
    return ()=>clearInterval(iv);
  },[autoOn,logado,temDados,salvarNoDrive]);

  const [showPastaGlobal, setShowPastaGlobal] = React.useState(false);

  const carregarDoDrive = React.useCallback((dados, arq) => {
    // Abre o paciente com TODAS as partes substituídas e vincula o arquivo certo para o salvamento automático.
    aplicarPacienteSalvo(dados, arq, {p1:setP1,p2:setP2,p3:setP3,p4:setP4State}, {p3,p4:p4State});
    setAviso("");
  },[setP1,setP2,setP3,setP4State,p3,p4State]);

  if(!logado) return null;

  const statusIcon = status==="saving"?"⏳":status==="saved"?"✅":status==="error"?"⚠️":status==="conflict"?"⛔":status==="loading"?"🔄":"⚪";
  const statusText = status==="saving"?"Salvando...":status==="saved"?"Sincronizado":status==="error"?"Erro ao salvar":status==="conflict"?"Salvamento pausado":status==="loading"?"Carregando...":"";
  const timeFmt = lastSaved ? lastSaved.toLocaleTimeString("pt-BR",{hour:"2-digit",minute:"2-digit"}) : "";

  const corBorda = status==="saved"?"#4CAF50":status==="error"?"#E57373":status==="conflict"?"#C62828":GOLD;
  const mostrarMenuCompleto = !recolhido || status==="conflict";
  return (<>
    {!mostrarMenuCompleto && <div className="no-print" onClick={()=>setRecolhido(false)} title="Abrir menu de salvamento" style={{position:"fixed",top:60,right:12,zIndex:180,width:36,height:36,borderRadius:"50%",display:"flex",alignItems:"center",justifyContent:"center",background:"rgba(255,255,255,0.97)",border:"1.5px solid "+corBorda,boxShadow:"0 3px 12px rgba(0,0,0,0.12)",fontSize:15,cursor:"pointer"}}>{statusIcon}</div>}
    {mostrarMenuCompleto && <div className="no-print" style={{position:"fixed",top:60,right:12,zIndex:180,display:"flex",alignItems:"center",gap:8,background:"rgba(255,255,255,0.97)",border:"1.5px solid "+(status==="saved"?"#4CAF50":status==="error"?"#E57373":GOLD),borderRadius:12,padding:"8px 14px",boxShadow:"0 3px 12px rgba(0,0,0,0.12)",fontSize:11}}>
      <span style={{fontSize:14}}>{statusIcon}</span>
      <div style={{display:"flex",flexDirection:"column",gap:1}}>
        {statusText&&<span style={{color:status==="error"?"#C62828":status==="saved"?"#2E7D32":"#5C4A2A",fontWeight:600,fontSize:11}}>{statusText}</span>}
        {timeFmt&&status==="saved"&&<span style={{color:"#9A8060",fontSize:9}}>às {timeFmt}</span>}
        {aviso&&status==="conflict"&&<span style={{color:"#C62828",fontSize:9,maxWidth:230,lineHeight:1.3,whiteSpace:"normal"}}>{aviso}</span>}
      </div>
      <div style={{width:1,height:24,background:BORDER,margin:"0 2px"}}/>
      <div onClick={()=>{setAutoOn(!autoOn);if(!autoOn)salvarNoDrive(true);}} style={{padding:"5px 12px",borderRadius:8,cursor:"pointer",background:autoOn?"#E8F5E9":"#fff",border:"1.5px solid "+(autoOn?"#4CAF50":BORDER),color:autoOn?"#2E7D32":"#9A8060",fontWeight:700,fontSize:10}}>
        {autoOn?"☁ Auto ✓":"☁ Auto"}
      </div>
      {!autoOn&&<div onClick={()=>salvarNoDrive(true)} style={{padding:"5px 12px",borderRadius:8,cursor:"pointer",background:"#fff",border:"1.5px solid "+GOLD,color:GOLD_DARK,fontWeight:600,fontSize:10}}>
        Salvar
      </div>}
      <div onClick={()=>setShowPastaGlobal(true)} style={{padding:"5px 12px",borderRadius:8,cursor:"pointer",background:GOLD_PALE,border:"1.5px solid "+GOLD,color:GOLD_DARK,fontWeight:700,fontSize:10}}>
        ☁ Pacientes
      </div>
      {status!=="conflict"&&<div onClick={()=>setRecolhido(true)} title="Recolher menu" style={{width:26,height:26,borderRadius:"50%",display:"flex",alignItems:"center",justifyContent:"center",cursor:"pointer",color:"#9A8060",fontSize:16,border:"1px solid "+BORDER,background:"#fff"}}>›</div>}
    </div>}
    {showPastaGlobal&&<DrivePastaModal onClose={()=>setShowPastaGlobal(false)} onCarregar={(dados,arq)=>{carregarDoDrive(dados,arq);setShowPastaGlobal(false);}}/>}
  </>);
}

// ─── FORMULÁRIO PÚBLICO DO PACIENTE (via WhatsApp) ─────────────
function AssinaturaCanvas({value, onChange}) {
  const canvasRef = React.useRef(null);
  const [desenhando, setDesenhando] = React.useState(false);
  const [temTraco, setTemTraco] = React.useState(!!value);

  React.useEffect(()=>{
    if(value && canvasRef.current) {
      const img = new Image();
      img.onload = ()=>{
        const ctx = canvasRef.current.getContext("2d");
        ctx.clearRect(0,0,canvasRef.current.width,canvasRef.current.height);
        ctx.drawImage(img,0,0);
      };
      img.src = value;
    }
  },[]);

  const getPos = (e) => {
    const r = canvasRef.current.getBoundingClientRect();
    const t = e.touches ? e.touches[0] : e;
    return {x:t.clientX-r.left, y:t.clientY-r.top};
  };

  const iniciar = (e) => {
    e.preventDefault();
    setDesenhando(true);
    const ctx = canvasRef.current.getContext("2d");
    const p = getPos(e);
    ctx.beginPath();
    ctx.moveTo(p.x,p.y);
  };

  const mover = (e) => {
    if(!desenhando) return;
    e.preventDefault();
    const ctx = canvasRef.current.getContext("2d");
    const p = getPos(e);
    ctx.lineWidth = 2;
    ctx.lineCap = "round";
    ctx.strokeStyle = "#1C1410";
    ctx.lineTo(p.x,p.y);
    ctx.stroke();
    setTemTraco(true);
  };

  const parar = () => {
    setDesenhando(false);
    if(canvasRef.current && temTraco) {
      onChange(canvasRef.current.toDataURL("image/png"));
    }
  };

  const limpar = () => {
    const ctx = canvasRef.current.getContext("2d");
    ctx.clearRect(0,0,canvasRef.current.width,canvasRef.current.height);
    setTemTraco(false);
    onChange("");
  };

  return (
    <div>
      <canvas ref={canvasRef} width={320} height={140}
        onMouseDown={iniciar} onMouseMove={mover} onMouseUp={parar} onMouseLeave={parar}
        onTouchStart={iniciar} onTouchMove={mover} onTouchEnd={parar}
        style={{width:"100%",maxWidth:320,height:140,border:"2px solid "+BORDER,borderRadius:4,background:"#fff",touchAction:"none",cursor:"crosshair"}}
      />
      {temTraco&&<div onClick={limpar} style={{fontSize:10,color:"#E57373",cursor:"pointer",marginTop:6}}>✕ Limpar assinatura</div>}
    </div>
  );
}

// ─── PRONTUÁRIO CLÍNICO ───────────────────────────────────────────────────
// Registro de rotina de cada visita (independente do Plano/Procedimentos).
// Uma entrada por dia de atendimento: data + descrição livre (pensada pra
// ditado por voz) + assinatura do dentista (feita na hora, a cada entrada)
// + assinatura do paciente (na hora OU depois via link, mesmo mecanismo
// técnico do link de anamnese via WhatsApp).
// Carimbo de assinatura: horário do SERVIDOR do Firebase (não o relógio do aparelho do paciente).
function carimboAssinatura(original, novaAssinatura) {
  if(!novaAssinatura) return {assinadoEm: null};
  if(original && original.assinaturaPaciente === novaAssinatura) return {};
  return {assinadoEm: window.firebase.database.ServerValue.TIMESTAMP};
}
function fmtAssinadoEm(ts) {
  if(!ts) return "";
  const d = new Date(ts);
  if(isNaN(d.getTime())) return "";
  const data = d.toLocaleDateString("pt-BR",{timeZone:"America/Sao_Paulo"});
  const hora = d.toLocaleTimeString("pt-BR",{timeZone:"America/Sao_Paulo",hour:"2-digit",minute:"2-digit"});
  return "Assinado em "+data+" às "+hora;
}
// Carimbo da assinatura de quem atendeu: só grava em assinatura nova; registros antigos sem carimbo continuam sem.
function carimboDentista(original, novaAssinatura) {
  if(!novaAssinatura) return {assinadoDentistaEm: null};
  if(original && original.assinaturaDentista === novaAssinatura) return {};
  return {assinadoDentistaEm: window.firebase.database.ServerValue.TIMESTAMP};
}
// Data e hora em que o arquivo foi anexado (horário de envio ao Drive, fuso de Brasília).
function fmtAnexadoEm(iso, curto) {
  if(!iso) return "";
  const d = new Date(iso);
  if(isNaN(d.getTime())) return "";
  const data = d.toLocaleDateString("pt-BR",curto?{timeZone:"America/Sao_Paulo",day:"2-digit",month:"2-digit",year:"2-digit"}:{timeZone:"America/Sao_Paulo"});
  const hora = d.toLocaleTimeString("pt-BR",{timeZone:"America/Sao_Paulo",hour:"2-digit",minute:"2-digit"});
  return curto ? data+" "+hora : "Anexado em "+data+" às "+hora;
}
function CarimboAssinatura({ts}) {
  const txt = fmtAssinadoEm(ts);
  if(!txt) return null;
  return <div style={{fontSize:8,color:"#9A8060",marginTop:2,lineHeight:1.3}}>{txt}</div>;
}
// Registro assinado pelo paciente fica protegido, como no papel: não edita nem exclui.
// (Mesmo critério da regra de segurança do banco: assinatura do paciente preenchida.)
function entradaAssinadaPeloPaciente(e) { return !!(e && e.assinaturaPaciente && String(e.assinaturaPaciente).length>0); }
const MSG_REGISTRO_TRAVADO = "Este registro já foi assinado pelo paciente e não pode ser alterado nem excluído. Para corrigir, crie uma nova entrada com a informação certa e peça uma nova assinatura.";
const PRONTUARIO_FB_PATH = "prontuario_visitas";
const GRUPO_ASSINATURA_FB_PATH = "assinaturas_grupo";

function Prontuario({p1, equipeGlobal}) {
  const equipe = equipeGlobal || EQUIPE;
  const driveLogado = useDriveLogado();
  const cpfPaciente = (p1.cpf||"").replace(/\D/g,"");
  const [todasEntradas, setTodasEntradas] = React.useState(null);
  const [erroCarregamento, setErroCarregamento] = React.useState(null);
  const [showNova, setShowNova] = React.useState(false);
  const [editandoKey, setEditandoKey] = React.useState(null);
  const [novaData, setNovaData] = React.useState(()=>new Date().toISOString().split("T")[0]);
  const [novaDescricao, setNovaDescricao] = React.useState("");
  const [novaObsInterna, setNovaObsInterna] = React.useState("");
  const [novoDentistaResp, setNovoDentistaResp] = React.useState("");
  const [assDentista, setAssDentista] = React.useState("");
  const [assPaciente, setAssPaciente] = React.useState("");
  const [modoAssPaciente, setModoAssPaciente] = React.useState("presencial");
  const [incluirPagamento, setIncluirPagamento] = React.useState(false);
  const [salvando, setSalvando] = React.useState(false);
  const [obsAbertas, setObsAbertas] = React.useState({});
  const [filtroHistorico, setFiltroHistorico] = React.useState({procedimentos:true, faltas:true, pagamentos:true});
  const [galeriaIndex, setGaleriaIndex] = React.useState(null);
  const [galeriaZoom, setGaleriaZoom] = React.useState(false);
  const [imprimindoFotos, setImprimindoFotos] = React.useState(false);
  const [showFalta, setShowFalta] = React.useState(false);
  const [editandoFaltaKey, setEditandoFaltaKey] = React.useState(null);
  const [faltaOcorrencia, setFaltaOcorrencia] = React.useState(null);
  const [faltaData, setFaltaData] = React.useState(()=>new Date().toISOString().split("T")[0]);
  const [faltaConfirmou, setFaltaConfirmou] = React.useState(null);
  const [faltaAntecedencia, setFaltaAntecedencia] = React.useState(null);
  const [faltaDentista, setFaltaDentista] = React.useState("");
  const [faltaAssinatura, setFaltaAssinatura] = React.useState("");
  const [faltaPedirAssPaciente, setFaltaPedirAssPaciente] = React.useState(false);
  const [faltaModoAssPaciente, setFaltaModoAssPaciente] = React.useState("presencial");
  const [faltaAssPaciente, setFaltaAssPaciente] = React.useState("");
  const [faltaSalvando, setFaltaSalvando] = React.useState(false);
  const [showPagamento, setShowPagamento] = React.useState(false);
  const [editandoPagamentoKey, setEditandoPagamentoKey] = React.useState(null);
  const [pagData, setPagData] = React.useState(()=>new Date().toISOString().split("T")[0]);
  const [pagValor, setPagValor] = React.useState("");
  const [pagForma, setPagForma] = React.useState(null);
  const [pagDestinatario, setPagDestinatario] = React.useState(null);
  const [pagObs, setPagObs] = React.useState("");
  const [pagDentista, setPagDentista] = React.useState("");
  const [pagAssDentista, setPagAssDentista] = React.useState("");
  const [pagAssPaciente, setPagAssPaciente] = React.useState("");
  const [pagModoAss, setPagModoAss] = React.useState("presencial");
  const [pagSalvando, setPagSalvando] = React.useState(false);
  const [showScans, setShowScans] = React.useState(false);
  const [scans, setScans] = React.useState(null);
  const [scansCount, setScansCount] = React.useState(null); // quantos anexos o paciente aberto tem (null = ainda não sabemos)
  const [enviandoScans, setEnviandoScans] = React.useState(false);
  const [scanProgresso, setScanProgresso] = React.useState("");
  const [showHistorico, setShowHistorico] = React.useState(false);
  const [showPendencias, setShowPendencias] = React.useState(false);
  const [pendenciasSel, setPendenciasSel] = React.useState(new Set());
  const [linkGrupo, setLinkGrupo] = React.useState(null);
  const [gerandoGrupo, setGerandoGrupo] = React.useState(false);

  const dataFmt = d => d ? new Date(d+"T12:00:00").toLocaleDateString("pt-BR") : "—";

  React.useEffect(()=>{
    onFirebaseReady(()=>{
      _fbDb.ref(PRONTUARIO_FB_PATH).on("value",(snap)=>{
        const data = snap.val();
        setTodasEntradas(!data ? [] : Object.entries(data).map(([key,v])=>({...v,_key:key})));
      }, (err)=>{ setErroCarregamento(err.message); });
    });
    return ()=>{ if(_fbDb) _fbDb.ref(PRONTUARIO_FB_PATH).off(); };
  },[]);

  const entradas = React.useMemo(()=>{
    if(!todasEntradas) return null;
    return todasEntradas.filter(e=>e.cpfPaciente===cpfPaciente)
      .sort((a,b)=>(b.data||"").localeCompare(a.data||"")||(b.criadoEm||"").localeCompare(a.criadoEm||""));
  },[todasEntradas,cpfPaciente]);
  const pendenciasCount = (entradas||[]).filter(e=>e.statusPaciente==="pendente").length;

  const resetForm = () => {
    setEditandoKey(null);
    setNovaData(new Date().toISOString().split("T")[0]);
    setNovaDescricao(""); setNovaObsInterna(""); setNovoDentistaResp(""); setAssDentista(""); setAssPaciente(""); setModoAssPaciente("presencial");
    setIncluirPagamento(false); setPagValor(""); setPagForma(null); setPagDestinatario(null); setPagObs("");
  };

  const iniciarEdicao = (e) => {
    if(entradaAssinadaPeloPaciente(e)) { showToast(MSG_REGISTRO_TRAVADO,"error"); return; }
    setEditandoKey(e._key);
    setNovaData(e.data||new Date().toISOString().split("T")[0]);
    setNovaDescricao(e.descricao||"");
    setNovaObsInterna(e.obsInterna||"");
    setNovoDentistaResp(e.dentistaResponsavel||"");
    setAssDentista(e.assinaturaDentista||"");
    setAssPaciente(e.assinaturaPaciente||"");
    setModoAssPaciente(e.assinaturaPaciente?"presencial":"link");
    if(e.pagamentoPendente) {
      setIncluirPagamento(true);
      setPagValor(e.pagamentoPendente.valor!=null?String(e.pagamentoPendente.valor):"");
      setPagForma(e.pagamentoPendente.forma||null);
      setPagDestinatario(e.pagamentoPendente.destinatario||null);
      setPagObs(e.pagamentoPendente.obsInterna||"");
    } else {
      setIncluirPagamento(false); setPagValor(""); setPagForma(null); setPagDestinatario(null); setPagObs("");
    }
    setShowNova(true);
  };

  const excluirEntrada = (key) => {
    if(entradaAssinadaPeloPaciente((todasEntradas||[]).find(x=>x._key===key))) { showToast(MSG_REGISTRO_TRAVADO,"error"); return; }
    if(!window.confirm("Excluir esta entrada do prontuário? Esta ação não pode ser desfeita.")) return;
    if(!_fbDb) { showToast("Sem conexão com a nuvem no momento.","error"); return; }
    _fbDb.ref(PRONTUARIO_FB_PATH+"/"+key).remove()
      .then(()=>showToast("Entrada excluída."))
      .catch(e=>showToast("Erro ao excluir: "+e.message,"error"));
  };

  const salvarEntrada = () => {
    if(!cpfPaciente) { showToast("Preencha o CPF do paciente na aba Paciente antes de registrar.","error"); return; }
    if(!novaDescricao.trim()) { showToast("Descreva o que foi feito nesta visita.","error"); return; }
    if(!novoDentistaResp) { showToast("Selecione o responsável por esta entrada.","error"); return; }
    if(!assDentista) { showToast("Colete a assinatura de quem atendeu antes de salvar.","error"); return; }
    if(modoAssPaciente==="presencial" && !assPaciente) { showToast("Colete a assinatura do paciente, ou escolha \"Enviar link depois\".","error"); return; }
    const pagValorNum = parseFloat(String(pagValor).replace(",","."));
    if(incluirPagamento) {
      if(!pagValorNum || pagValorNum<=0) { showToast("Informe o valor recebido do pagamento.","error"); return; }
      if(!pagForma) { showToast("Selecione a forma de pagamento.","error"); return; }
      if(!pagDestinatario) { showToast("Informe se o valor foi para o dentista ou para a clínica.","error"); return; }
    }
    if(!_fbDb) { showToast("Sem conexão com a nuvem no momento.","error"); return; }
    setSalvando(true);
    const campos = {
      cpfPaciente, nomePaciente: p1.nome||"", data: novaData, descricao: novaDescricao.trim(),
      obsInterna: novaObsInterna.trim(), dentistaResponsavel: novoDentistaResp,
      assinaturaDentista: assDentista, assinaturaPaciente: modoAssPaciente==="presencial" ? assPaciente : "",
      statusPaciente: modoAssPaciente==="presencial" ? "assinado" : "pendente",
      pagamentoPendente: (incluirPagamento && modoAssPaciente==="link") ? {
        valor: pagValorNum, forma: pagForma, destinatario: pagDestinatario, obsInterna: pagObs.trim()
      } : null,
    };
    const entradaOriginal = editandoKey ? (todasEntradas||[]).find(x=>x._key===editandoKey) : null;
    Object.assign(campos, carimboAssinatura(entradaOriginal, campos.assinaturaPaciente), carimboDentista(entradaOriginal, campos.assinaturaDentista));
    const assinaturaMantida = !!(entradaOriginal && entradaOriginal.assinaturaPaciente === assPaciente);
    const nomesForma = {dinheiro:"Dinheiro",pix:"PIX",debito:"Cartão de débito",credito:"Cartão de crédito",boleto:"Boleto"};
    const criarPagamentoVinculado = () => {
      if(!incluirPagamento || modoAssPaciente!=="presencial") return Promise.resolve();
      const descricaoPag = "Pagamento de "+fmt(pagValorNum)+" via "+(nomesForma[pagForma]||pagForma)+" — repassado para "+(pagDestinatario==="dentista"?"o dentista":"a clínica")+".";
      const camposPag = {
        cpfPaciente, nomePaciente: p1.nome||"", data: novaData, descricao: descricaoPag,
        tipo:"pagamento", valor: pagValorNum, forma: pagForma, destinatario: pagDestinatario,
        obsInterna: pagObs.trim(), dentistaResponsavel: novoDentistaResp,
        assinaturaDentista: assDentista, assinaturaPaciente: assPaciente,
        statusPaciente: "assinado", criadoEm: new Date().toISOString(),
        assinadoDentistaEm: window.firebase.database.ServerValue.TIMESTAMP,
        assinadoEm: assinaturaMantida ? (entradaOriginal.assinadoEm||null) : window.firebase.database.ServerValue.TIMESTAMP,
      };
      const keyPag = _fbDb.ref(PRONTUARIO_FB_PATH).push().key;
      return _fbDb.ref(PRONTUARIO_FB_PATH+"/"+keyPag).set(camposPag);
    };
    const aoTerminar = () => {
      setSalvando(false); setShowNova(false); resetForm();
      showToast(editandoKey ? (incluirPagamento ? "Entrada atualizada e pagamento registrado." : "Entrada atualizada.") : (incluirPagamento && modoAssPaciente==="presencial" ? "Entrada e pagamento registrados no prontuário" : incluirPagamento && modoAssPaciente==="link" ? "Entrada salva — o link já inclui o pagamento a confirmar" : modoAssPaciente==="presencial" ? "Entrada registrada no prontuário" : "Entrada salva — copie o link para o paciente assinar"));
    };
    const aoFalhar = e => { setSalvando(false); showToast("Erro ao salvar: "+e.message,"error"); };
    if(editandoKey) {
      if(entradaAssinadaPeloPaciente((todasEntradas||[]).find(x=>x._key===editandoKey))) { setSalvando(false); showToast(MSG_REGISTRO_TRAVADO,"error"); return; }
      _fbDb.ref(PRONTUARIO_FB_PATH+"/"+editandoKey).update(campos).then(criarPagamentoVinculado).then(aoTerminar).catch(aoFalhar);
    } else {
      const key = _fbDb.ref(PRONTUARIO_FB_PATH).push().key;
      _fbDb.ref(PRONTUARIO_FB_PATH+"/"+key).set({...campos, criadoEm:new Date().toISOString()}).then(criarPagamentoVinculado).then(aoTerminar).catch(aoFalhar);
    }
  };

  const linkVisita = (key) => (typeof window!=="undefined"?window.location.origin:"")+"/v/"+key;
  const copiarLink = (key) => {
    const link = linkVisita(key);
    if(navigator.clipboard) navigator.clipboard.writeText(link).then(()=>showToast("Link copiado! Envie pelo WhatsApp para o paciente.")).catch(()=>showToast("Não foi possível copiar o link","error"));
  };

  const togglePendencia = (key) => {
    setPendenciasSel(prev => {
      const nova = new Set(prev);
      if(nova.has(key)) nova.delete(key); else nova.add(key);
      return nova;
    });
  };

  const gerarLinkGrupo = () => {
    if(pendenciasSel.size===0) { showToast("Selecione ao menos uma pendência.","error"); return; }
    if(!_fbDb) { showToast("Sem conexão com a nuvem no momento.","error"); return; }
    setGerandoGrupo(true);
    const chaves = Array.from(pendenciasSel);
    if(chaves.length===1) {
      // um item só: usa o link normal de sempre, sem precisar do registro de grupo
      setGerandoGrupo(false);
      setLinkGrupo(linkVisita(chaves[0]));
      return;
    }
    const groupId = _fbDb.ref(GRUPO_ASSINATURA_FB_PATH).push().key;
    _fbDb.ref(GRUPO_ASSINATURA_FB_PATH+"/"+groupId).set({chaves, cpfPaciente, criadoEm:new Date().toISOString()}).then(()=>{
      setGerandoGrupo(false);
      setLinkGrupo((typeof window!=="undefined"?window.location.origin:"")+"/v/g/"+groupId);
    }).catch(e=>{ setGerandoGrupo(false); showToast("Erro ao gerar link: "+e.message,"error"); });
  };

  const copiarLinkGrupo = () => {
    if(!linkGrupo) return;
    if(navigator.clipboard) navigator.clipboard.writeText(linkGrupo).then(()=>showToast("Link copiado! Envie pelo WhatsApp para o paciente.")).catch(()=>showToast("Não foi possível copiar o link","error"));
  };

  const resetFalta = () => {
    setEditandoFaltaKey(null);
    setFaltaOcorrencia(null); setFaltaConfirmou(null); setFaltaAntecedencia(null);
    setFaltaData(new Date().toISOString().split("T")[0]);
    setFaltaDentista(""); setFaltaAssinatura("");
    setFaltaPedirAssPaciente(false); setFaltaModoAssPaciente("presencial"); setFaltaAssPaciente("");
  };

  const iniciarEdicaoFalta = (e) => {
    if(entradaAssinadaPeloPaciente(e)) { showToast(MSG_REGISTRO_TRAVADO,"error"); return; }
    setEditandoFaltaKey(e._key);
    setFaltaOcorrencia(e.ocorrencia || "faltou");
    setFaltaConfirmou(e.confirmouAntes!==undefined ? e.confirmouAntes : !!e.agravante);
    setFaltaAntecedencia(e.antecedencia || null);
    setFaltaData(e.data||new Date().toISOString().split("T")[0]);
    setFaltaDentista(e.dentistaResponsavel||"");
    setFaltaAssinatura(e.assinaturaDentista||"");
    const pediuAss = e.statusPaciente==="assinado" || e.statusPaciente==="pendente";
    setFaltaPedirAssPaciente(pediuAss);
    setFaltaModoAssPaciente(e.assinaturaPaciente ? "presencial" : "link");
    setFaltaAssPaciente(e.assinaturaPaciente||"");
    setShowFalta(true);
  };

  const registrarFalta = () => {
    if(!faltaOcorrencia) { showToast("Selecione: faltou ou remarcou.","error"); return; }
    if(faltaConfirmou===null) { showToast("Informe se a consulta estava confirmada previamente.","error"); return; }
    if(!faltaAntecedencia) { showToast("Informe a antecedência do aviso.","error"); return; }
    if(!faltaDentista) { showToast("Selecione o responsável.","error"); return; }
    if(!faltaAssinatura) { showToast("Colete a assinatura de quem atendeu.","error"); return; }
    if(faltaPedirAssPaciente && faltaModoAssPaciente==="presencial" && !faltaAssPaciente) { showToast("Colete a assinatura do paciente, ou escolha \"Enviar link depois\".","error"); return; }
    if(!cpfPaciente) { showToast("Preencha o CPF do paciente na aba Paciente antes de registrar.","error"); return; }
    if(!_fbDb) { showToast("Sem conexão com a nuvem no momento.","error"); return; }
    setFaltaSalvando(true);
    const onus = faltaAntecedencia==="menos24";
    const descricao = (faltaOcorrencia==="remarcou" ? "Paciente remarcou a consulta." : "Paciente não compareceu à consulta.")
      + (faltaConfirmou ? " Consulta estava confirmada previamente." : " Consulta não havia sido confirmada previamente.")
      + (onus ? " Aviso com menos de 24h (ou sem aviso) — sujeito a ônus para convênio." : " Aviso com mais de 24h de antecedência — sem ônus para convênio.");
    const statusPacienteFalta = !faltaPedirAssPaciente ? "nao_compareceu" : (faltaModoAssPaciente==="presencial" ? "assinado" : "pendente");
    const campos = {
      cpfPaciente, nomePaciente: p1.nome||"", data: faltaData, descricao,
      tipo:"falta", ocorrencia: faltaOcorrencia, confirmouAntes: faltaConfirmou, antecedencia: faltaAntecedencia, onus,
      agravante: !!faltaConfirmou,
      dentistaResponsavel: faltaDentista,
      assinaturaDentista: faltaAssinatura,
      assinaturaPaciente: (faltaPedirAssPaciente && faltaModoAssPaciente==="presencial") ? faltaAssPaciente : "",
      statusPaciente: statusPacienteFalta,
    };
    const faltaOriginal = editandoFaltaKey ? (todasEntradas||[]).find(x=>x._key===editandoFaltaKey) : null;
    Object.assign(campos, carimboAssinatura(faltaOriginal, campos.assinaturaPaciente), carimboDentista(faltaOriginal, campos.assinaturaDentista));
    const aoTerminar = () => {
      setFaltaSalvando(false); setShowFalta(false); resetFalta();
      showToast(editandoFaltaKey ? "Falta atualizada." : "Falta registrada no prontuário.");
    };
    const aoFalhar = e => { setFaltaSalvando(false); showToast("Erro ao salvar: "+e.message,"error"); };
    if(editandoFaltaKey) {
      if(entradaAssinadaPeloPaciente((todasEntradas||[]).find(x=>x._key===editandoFaltaKey))) { setFaltaSalvando(false); showToast(MSG_REGISTRO_TRAVADO,"error"); return; }
      _fbDb.ref(PRONTUARIO_FB_PATH+"/"+editandoFaltaKey).update(campos).then(aoTerminar).catch(aoFalhar);
    } else {
      const key = _fbDb.ref(PRONTUARIO_FB_PATH).push().key;
      _fbDb.ref(PRONTUARIO_FB_PATH+"/"+key).set({...campos, criadoEm:new Date().toISOString()}).then(aoTerminar).catch(aoFalhar);
    }
  };

  const resetPagamento = () => {
    setEditandoPagamentoKey(null);
    setPagData(new Date().toISOString().split("T")[0]);
    setPagValor(""); setPagForma(null); setPagDestinatario(null); setPagObs("");
    setPagDentista(""); setPagAssDentista(""); setPagAssPaciente(""); setPagModoAss("presencial");
  };

  // Trocar de paciente (pela lista de pacientes, acessível de qualquer tela) não
  // desmontava esse componente — qualquer formulário deixado aberto (Nova entrada, Falta,
  // Pagamento) continuava com o texto já digitado, mas passava a salvar com o CPF do
  // novo paciente assim que confirmado, misturando o conteúdo de um com o cadastro do
  // outro. Agora, trocar de paciente fecha e descarta qualquer formulário em edição.
  const cpfPacienteRef = React.useRef(cpfPaciente);
  React.useEffect(()=>{
    if(cpfPacienteRef.current !== cpfPaciente) {
      cpfPacienteRef.current = cpfPaciente;
      if(showNova || showFalta || showPagamento) {
        showToast("Paciente trocado — formulário em aberto foi descartado por segurança.","error");
      }
      setShowNova(false); resetForm();
      setShowFalta(false); resetFalta();
      setShowPagamento(false); resetPagamento();
      // Anexos do paciente anterior nunca ficam para o novo: fecha a janela e zera a lista e a contagem.
      setShowScans(false); setScans(null); setScansCount(null);
    }
  },[cpfPaciente]);

  // Contagem de anexos em segundo plano (só metadados, sem baixar imagens): o botão já mostra se há
  // arquivo, sem precisar abrir a janela e esperar. Só roda com CPF completo e Drive conectado.
  React.useEffect(()=>{
    if(cpfPaciente.length!==11 || !driveLogado) return;
    let ativo = true;
    const t = setTimeout(()=>{
      gdriveListarScans(cpfPaciente).then(l=>{ if(ativo) setScansCount(l.length); }).catch(()=>{});
    }, 600);
    return ()=>{ ativo = false; clearTimeout(t); };
  },[cpfPaciente, driveLogado]);
  const qtdScans = scans!==null ? scans.length : scansCount;

  const iniciarEdicaoPagamento = (e) => {
    if(entradaAssinadaPeloPaciente(e)) { showToast(MSG_REGISTRO_TRAVADO,"error"); return; }
    setEditandoPagamentoKey(e._key);
    setPagData(e.data||new Date().toISOString().split("T")[0]);
    setPagValor(e.valor!=null?String(e.valor):"");
    setPagForma(e.forma||null);
    setPagDestinatario(e.destinatario||null);
    setPagObs(e.obsInterna||"");
    setPagDentista(e.dentistaResponsavel||"");
    setPagAssDentista(e.assinaturaDentista||"");
    setPagAssPaciente(e.assinaturaPaciente||"");
    setPagModoAss(e.assinaturaPaciente?"presencial":"link");
    setShowPagamento(true);
  };

  const registrarPagamento = () => {
    const valorNum = parseFloat(String(pagValor).replace(",","."));
    if(!valorNum || valorNum<=0) { showToast("Informe o valor recebido.","error"); return; }
    if(!pagForma) { showToast("Selecione a forma de pagamento.","error"); return; }
    if(!pagDestinatario) { showToast("Informe se o valor foi para o dentista ou para a clínica.","error"); return; }
    if(!pagDentista) { showToast("Selecione o responsável.","error"); return; }
    if(!pagAssDentista) { showToast("Colete a assinatura de quem atendeu.","error"); return; }
    if(pagModoAss==="presencial" && !pagAssPaciente) { showToast("Colete a assinatura do paciente, ou escolha \"Enviar link depois\".","error"); return; }
    if(!cpfPaciente) { showToast("Preencha o CPF do paciente na aba Paciente antes de registrar.","error"); return; }
    if(!_fbDb) { showToast("Sem conexão com a nuvem no momento.","error"); return; }
    setPagSalvando(true);
    const nomesForma = {dinheiro:"Dinheiro",pix:"PIX",debito:"Cartão de débito",credito:"Cartão de crédito",boleto:"Boleto"};
    const descricao = "Pagamento de "+fmt(valorNum)+" via "+(nomesForma[pagForma]||pagForma)+" — repassado para "+(pagDestinatario==="dentista"?"o dentista":"a clínica")+".";
    const campos = {
      cpfPaciente, nomePaciente: p1.nome||"", data: pagData, descricao,
      tipo:"pagamento", valor: valorNum, forma: pagForma, destinatario: pagDestinatario,
      obsInterna: pagObs.trim(), dentistaResponsavel: pagDentista,
      assinaturaDentista: pagAssDentista, assinaturaPaciente: pagModoAss==="presencial" ? pagAssPaciente : "",
      statusPaciente: pagModoAss==="presencial" ? "assinado" : "pendente",
    };
    const pagOriginal = editandoPagamentoKey ? (todasEntradas||[]).find(x=>x._key===editandoPagamentoKey) : null;
    Object.assign(campos, carimboAssinatura(pagOriginal, campos.assinaturaPaciente), carimboDentista(pagOriginal, campos.assinaturaDentista));
    const aoTerminar = () => {
      setPagSalvando(false); setShowPagamento(false); resetPagamento();
      showToast(editandoPagamentoKey ? "Pagamento atualizado." : (pagModoAss==="presencial" ? "Pagamento registrado no prontuário." : "Pagamento salvo — copie o link para o paciente assinar."));
    };
    const aoFalhar = e => { setPagSalvando(false); showToast("Erro ao salvar: "+e.message,"error"); };
    if(editandoPagamentoKey) {
      if(entradaAssinadaPeloPaciente((todasEntradas||[]).find(x=>x._key===editandoPagamentoKey))) { setPagSalvando(false); showToast(MSG_REGISTRO_TRAVADO,"error"); return; }
      _fbDb.ref(PRONTUARIO_FB_PATH+"/"+editandoPagamentoKey).update(campos).then(aoTerminar).catch(aoFalhar);
    } else {
      const key = _fbDb.ref(PRONTUARIO_FB_PATH).push().key;
      _fbDb.ref(PRONTUARIO_FB_PATH+"/"+key).set({...campos, criadoEm:new Date().toISOString()}).then(aoTerminar).catch(aoFalhar);
    }
  };

  const carregarScans = () => {
    if(!cpfPaciente) return;
    onFirebaseReady(async ()=>{
      try {
        if(!_gdriveToken) { setScans([]); return; }
        const lista = await gdriveListarScansComPreview(cpfPaciente);
        setScans(lista);
      } catch(e) { setScans([]); }
    });
  };

  const abrirScans = () => {
    setShowScans(true);
    if(scans===null) carregarScans();
  };

  const enviarScans = async (files) => {
    if(!cpfPaciente) { showToast("Preencha o CPF do paciente na aba Paciente antes de anexar.","error"); return; }
    if(!_gdriveToken) { showToast("Conecte o Google Drive primeiro (aba Arquivo).","error"); return; }
    setEnviandoScans(true);
    const lista = Array.from(files);
    const novosArquivos = [];
    for(let i=0;i<lista.length;i++){
      setScanProgresso("Enviando "+(i+1)+" de "+lista.length+"...");
      try {
        const ehImagem = lista[i].type.startsWith("image/");
        let arquivo = lista[i], mimeType = lista[i].type || "application/octet-stream";
        if(ehImagem) {
          try {
            arquivo = await comprimirImagem(lista[i]);
            mimeType = "image/jpeg";
          } catch(erroCompressao) {
            // Formato que o navegador não consegue abrir pra comprimir (comum em fotos
            // HEIC de iPhone) — sobe o arquivo original sem comprimir, em vez de descartar
            // o envio inteiro por causa disso.
            arquivo = lista[i]; mimeType = lista[i].type || "application/octet-stream";
          }
        }
        const resultado = await gdriveUploadScan(arquivo, mimeType, cpfPaciente, p1.nome||"", i);
        if(resultado && resultado.id) novosArquivos.push(resultado);
      } catch(e) { showToast("Erro ao enviar um dos arquivos: "+e.message,"error"); }
    }
    setScanProgresso("");
    setEnviandoScans(false);
    if(novosArquivos.length>0) {
      // Usa a confirmação que o próprio envio devolveu, em vez de buscar tudo de novo no
      // Drive — essa busca às vezes demora alguns segundos pra indexar um arquivo
      // recém-criado, fazendo ele "sumir" mesmo tendo subido certinho.
      const comPreview = await Promise.all(novosArquivos.map(async f => {
        const ehImg = (f.mimeType||"").startsWith("image/");
        try { return {...f, _ehImagem: ehImg, _previewUrl: await gdriveBaixarPreview(f.id, f.mimeType)}; }
        catch(e) { return {...f, _ehImagem: ehImg, _previewUrl: null}; }
      }));
      setScans(prev => [...(prev||[]), ...comPreview]);
      showToast(novosArquivos.length+" de "+lista.length+" arquivo(s) anexado(s).");
    } else {
      showToast("Não foi possível anexar — nenhum arquivo foi enviado.","error");
    }
  };

  const excluirScanArquivo = async (fileId) => {
    if(!window.confirm("Excluir esta página escaneada? Esta ação não pode ser desfeita.")) return;
    try {
      await gdriveExcluirScan(fileId);
      setScans(prev=>(prev||[]).filter(s=>s.id!==fileId));
    } catch(e) { showToast("Erro ao excluir: "+e.message,"error"); }
  };

  if(imprimindoFotos) {
    return (
      <div style={{maxWidth:900,margin:"0 auto",padding:"16px 20px 60px"}}>
        <div className="no-print" style={{display:"flex",gap:10,marginBottom:16}}>
          <div onClick={()=>setImprimindoFotos(false)} style={{padding:"10px 16px",border:"1px solid "+BORDER,borderRadius:6,fontSize:12,fontWeight:700,color:"#9A8060",cursor:"pointer"}}>← Voltar</div>
          <div onClick={()=>window.print()} style={{padding:"10px 16px",background:GOLD_DARK,color:"#fff",borderRadius:6,fontSize:12,fontWeight:700,cursor:"pointer"}}>🖨 Imprimir / Salvar PDF</div>
        </div>
        <div className="no-print" style={{fontSize:11,color:"#9A8060",marginBottom:16}}>Cada página/documento é impresso em tamanho real, um por folha, para manter a leitura do que estava escrito.</div>
        {(scans||[]).filter(s=>s._ehImagem&&s._previewUrl).map((s,i)=>(
          <div key={s.id} style={{pageBreakAfter:"always",breakAfter:"page",marginBottom:20,textAlign:"center"}}>
            {fmtAnexadoEm(s.createdTime) && <div style={{fontSize:10,color:"#9A8060",textAlign:"left",marginBottom:4}}>{fmtAnexadoEm(s.createdTime)}</div>}
            <img src={s._previewUrl} alt={s.name} style={{maxWidth:"100%",width:"100%",height:"auto"}}/>
          </div>
        ))}
      </div>
    );
  }

  if(showHistorico) {
    return (
      <div style={{maxWidth:720,margin:"0 auto",padding:"16px 20px 60px"}}>
        <div className="no-print" style={{display:"flex",gap:10,marginBottom:16}}>
          <div onClick={()=>setShowHistorico(false)} style={{padding:"10px 16px",border:"1px solid "+BORDER,borderRadius:6,fontSize:12,fontWeight:700,color:"#9A8060",cursor:"pointer"}}>← Voltar</div>
          <div onClick={()=>window.print()} style={{padding:"10px 16px",background:PURPLE,color:"#fff",borderRadius:6,fontSize:12,fontWeight:700,cursor:"pointer"}}>🖨 Imprimir / Salvar PDF</div>
        </div>
        <div className="no-print" style={{display:"flex",gap:8,flexWrap:"wrap",marginBottom:16}}>
          {[["procedimentos","Procedimentos"],["faltas","Faltas"],["pagamentos","Pagamentos"]].map(([k,l])=>(
            <div key={k} onClick={()=>setFiltroHistorico(prev=>({...prev,[k]:!prev[k]}))} style={{padding:"7px 14px",borderRadius:20,fontSize:12,fontWeight:700,cursor:"pointer",border:"1.5px solid "+(filtroHistorico[k]?PURPLE:BORDER),background:filtroHistorico[k]?PURPLE:"#fff",color:filtroHistorico[k]?"#fff":"#9A8060"}}>{l}</div>
          ))}
        </div>
        <div style={{borderBottom:"2px solid "+PURPLE,paddingBottom:12,marginBottom:16}}>
          <div style={{fontSize:10,letterSpacing:2,textTransform:"uppercase",color:PURPLE,fontWeight:700}}>Histórico Completo — Prontuário Clínico</div>
          <div style={{fontSize:19,fontWeight:700,color:"#2A1538",marginTop:4}}>{p1.nome||"Paciente sem nome"}</div>
          <div style={{fontSize:11,color:"#9A8060",marginTop:2}}>{p1.cpf?("CPF "+p1.cpf):""}{entradas?" · "+entradas.length+" registro(s)":""}</div>
        </div>
        {(entradas||[]).filter(e=>(e.tipo==="falta"&&filtroHistorico.faltas)||(e.tipo==="pagamento"&&filtroHistorico.pagamentos)||(e.tipo!=="falta"&&e.tipo!=="pagamento"&&filtroHistorico.procedimentos)).map(e=>(
          <div key={e._key} style={{borderBottom:"1px solid "+BORDER,padding:"12px 0",breakInside:"avoid"}}>
            <div style={{display:"flex",justifyContent:"space-between",gap:10,marginBottom:4}}>
              <div style={{fontSize:12.5,fontWeight:700,color:"#2A1538"}}>{dataFmt(e.data)}</div>
              <div style={{fontSize:10,fontWeight:700,color:e.tipo==="falta"?"#C62828":e.tipo==="pagamento"?"#2E7D32":PURPLE}}>
                {e.tipo==="falta"?(e.ocorrencia==="remarcou"?"Remarcou":"Faltou"):e.tipo==="pagamento"?("Pagamento — "+fmt(e.valor||0)):"Atendimento"}
              </div>
            </div>
            {e.dentistaResponsavel && <div style={{fontSize:10,color:PURPLE,fontWeight:600,marginBottom:3}}>{e.dentistaResponsavel}</div>}
            <div style={{fontSize:12,color:"#5C4A2A",lineHeight:1.5,whiteSpace:"pre-wrap"}}>{e.descricao}</div>
            {e.assinadoEm && fmtAssinadoEm(e.assinadoEm) && <div style={{fontSize:9,color:"#9A8060",marginTop:4}}>Paciente — {fmtAssinadoEm(e.assinadoEm)}</div>}
          </div>
        ))}
        {(!entradas||entradas.filter(e=>(e.tipo==="falta"&&filtroHistorico.faltas)||(e.tipo==="pagamento"&&filtroHistorico.pagamentos)||(e.tipo!=="falta"&&e.tipo!=="pagamento"&&filtroHistorico.procedimentos)).length===0) && <div style={{fontSize:12,color:"#9A8060",padding:20,textAlign:"center"}}>Nenhum registro encontrado com esse filtro.</div>}

        {scans&&scans.length>0 && (
          <div className="no-print" style={{marginTop:24,breakInside:"avoid"}}>
            <div style={{display:"flex",alignItems:"center",gap:10,borderTop:"2px solid "+GOLD,paddingTop:14,marginBottom:10}}>
              <div style={{fontSize:10,letterSpacing:2,textTransform:"uppercase",color:GOLD_DARK,fontWeight:700,flex:1}}>Páginas e documentos do prontuário em papel</div>
              <div onClick={()=>setImprimindoFotos(true)} style={{fontSize:10,fontWeight:700,color:GOLD_DARK,cursor:"pointer",padding:"4px 10px",border:"1px solid "+GOLD,borderRadius:20,whiteSpace:"nowrap"}}>🖼 Imprimir em tamanho real</div>
            </div>
            <div style={{fontSize:10,color:"#9A8060",marginBottom:10}}>Essas páginas não entram na impressão/PDF do histórico acima — a maioria é foto de texto impresso, que fica pequena demais pra ler nesse formato. Use o botão acima pra imprimir só elas, em tamanho real.</div>
            <div style={{display:"grid",gridTemplateColumns:"repeat(4,1fr)",gap:8}}>
              {scans.map((s,idx)=>(
                <div key={s.id} onClick={()=>{if(!s._previewUrl)return; if(s._ehImagem) setGaleriaIndex(idx); else window.open(s._previewUrl,"_blank");}} style={{position:"relative",border:"1px solid "+BORDER,borderRadius:4,overflow:"hidden",aspectRatio:"1",background:"#F5F2EC",cursor:s._previewUrl?"pointer":"default"}}>
                  <div style={{position:"absolute",left:0,right:0,bottom:0,zIndex:1,padding:"2px 3px",background:"rgba(0,0,0,0.55)",color:"#fff",fontSize:8,textAlign:"center",pointerEvents:"none"}}>{fmtAnexadoEm(s.createdTime,true)}</div>
                  {!s._previewUrl ? (
                    <div style={{width:"100%",height:"100%",display:"flex",alignItems:"center",justifyContent:"center",fontSize:10,color:"#9A8060"}}>...</div>
                  ) : s._ehImagem ? (
                    <img src={s._previewUrl} alt={s.name} style={{width:"100%",height:"100%",objectFit:"cover",display:"block"}}/>
                  ) : (
                    <div style={{width:"100%",height:"100%",display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",gap:4,padding:6}}>
                      <span style={{fontSize:22}}>📄</span>
                      <span style={{fontSize:8,color:"#9A8060",textAlign:"center",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap",width:"100%"}}>{s.name}</span>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
        {!_gdriveToken && (
          <div className="no-print" style={{marginTop:24,padding:"12px 14px",background:GOLD_PALE,border:"1px solid "+GOLD,borderRadius:6,fontSize:11,color:GOLD_DARK}}>
            Google Drive não conectado nesta sessão — conecte na aba Arquivo para ver as páginas digitalizadas aqui.
          </div>
        )}
        {galeriaIndex!==null && scans && (
          <div className="no-print" style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.92)",zIndex:400,display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center"}}>
            <div onClick={()=>{setGaleriaIndex(null);setGaleriaZoom(false);}} style={{position:"absolute",top:16,right:20,color:"#fff",fontSize:26,cursor:"pointer"}}>✕</div>
            <div style={{position:"absolute",top:18,left:20,color:"#fff",fontSize:13}}>{galeriaIndex+1} / {scans.length}</div>
            {fmtAnexadoEm(scans[galeriaIndex]?.createdTime) && <div style={{position:"absolute",top:20,left:0,right:0,textAlign:"center",color:"#fff",fontSize:12,pointerEvents:"none"}}>{fmtAnexadoEm(scans[galeriaIndex].createdTime)}</div>}
            {!galeriaZoom && galeriaIndex>0 && <div onClick={()=>{setGaleriaIndex(galeriaIndex-1);setGaleriaZoom(false);}} style={{position:"absolute",left:10,top:"50%",transform:"translateY(-50%)",color:"#fff",fontSize:34,cursor:"pointer",padding:10}}>‹</div>}
            {scans[galeriaIndex]?._previewUrl && (
              <div style={{width:"100%",height:"100%",overflow:galeriaZoom?"auto":"hidden",display:"flex",alignItems:galeriaZoom?"flex-start":"center",justifyContent:galeriaZoom?"flex-start":"center"}}>
                <img onClick={()=>setGaleriaZoom(!galeriaZoom)} src={scans[galeriaIndex]._previewUrl} alt="" style={galeriaZoom?{width:"220%",maxWidth:"none",cursor:"zoom-out"}:{maxWidth:"92vw",maxHeight:"85vh",objectFit:"contain",cursor:"zoom-in"}}/>
              </div>
            )}
            {!galeriaZoom && galeriaIndex<scans.length-1 && <div onClick={()=>{setGaleriaIndex(galeriaIndex+1);setGaleriaZoom(false);}} style={{position:"absolute",right:10,top:"50%",transform:"translateY(-50%)",color:"#fff",fontSize:34,cursor:"pointer",padding:10}}>›</div>}
          </div>
        )}
      </div>
    );
  }

  return (
    <div style={{padding:"16px 16px 90px",maxWidth:640,margin:"0 auto"}}>
      {!driveLogado && (
        <div className="no-print" onClick={async()=>{try{await gdriveEnsureScript();await gdriveLogin();}catch(e){showToast("Erro ao entrar: "+e.message,"error");}}} style={{display:"flex",alignItems:"center",gap:10,padding:"12px 16px",background:"#FDEAEA",border:"1.5px solid #C62828",borderRadius:6,marginBottom:14,cursor:"pointer"}}>
          <span style={{fontSize:18}}>⚠</span>
          <div style={{fontSize:12,color:"#C62828",fontWeight:600,lineHeight:1.4}}>Google Drive desconectado — toque para entrar. Enquanto isso, o que você preencher aqui pode não ser salvo na nuvem.</div>
        </div>
      )}
      {erroCarregamento && (
        <div className="no-print" style={{display:"flex",alignItems:"center",gap:10,padding:"12px 16px",background:"#FDEAEA",border:"1.5px solid #C62828",borderRadius:6,marginBottom:14}}>
          <span style={{fontSize:18}}>⚠</span>
          <div style={{fontSize:12,color:"#C62828",fontWeight:600,lineHeight:1.4}}>Erro ao carregar o prontuário: {erroCarregamento} — tente atualizar a página (Ctrl+Shift+R).</div>
        </div>
      )}
      <div style={{background:"#fff",border:"1px solid "+BORDER,borderRadius:6,padding:"16px 18px",marginBottom:14,display:"flex",justifyContent:"space-between",alignItems:"center",gap:12}}>
        <div style={{minWidth:0}}>
          <div style={{fontSize:9,letterSpacing:2,textTransform:"uppercase",color:PURPLE,fontWeight:700}}>Prontuário Clínico</div>
          <div style={{fontSize:15,fontWeight:700,color:"#2A1538",marginTop:2,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{p1.nome||"Paciente sem nome"}</div>
        </div>
        <div style={{display:"flex",gap:8,flexShrink:0}}>
          <div onClick={()=>{resetForm();setShowNova(true);}} style={{padding:"8px 16px",background:GOLD_DARK,color:"#fff",borderRadius:20,fontSize:12,fontWeight:700,cursor:"pointer",whiteSpace:"nowrap"}}>+ Nova entrada</div>
        </div>
      </div>

      <div style={{display:"flex",gap:8,flexWrap:"wrap",marginBottom:14}}>
        <div onClick={()=>{resetFalta();setShowFalta(true);}} style={{padding:"9px 14px",background:"#fff",border:"1.5px solid #C62828",color:"#C62828",borderRadius:20,fontSize:12,fontWeight:700,cursor:"pointer",whiteSpace:"nowrap"}}>Falta</div>
        <div onClick={()=>{resetPagamento();setShowPagamento(true);}} style={{padding:"9px 14px",background:"#fff",border:"1.5px solid #2E7D32",color:"#2E7D32",borderRadius:20,fontSize:12,fontWeight:700,cursor:"pointer",whiteSpace:"nowrap"}}>💰 Pagamento</div>
        <div onClick={abrirScans} style={{padding:"9px 14px",background:qtdScans>0?GOLD_DARK:"#fff",border:"1.5px solid "+GOLD_DARK,color:qtdScans>0?"#fff":GOLD_DARK,borderRadius:20,fontSize:12,fontWeight:700,cursor:"pointer",whiteSpace:"nowrap"}}>📎 Arquivos anexados{qtdScans>0?" · "+qtdScans:""}</div>
        {cpfPaciente&&<div onClick={()=>{setShowHistorico(true);carregarScans();}} style={{padding:"9px 14px",background:"#fff",border:"1.5px solid "+PURPLE,color:PURPLE,borderRadius:20,fontSize:12,fontWeight:700,cursor:"pointer",whiteSpace:"nowrap"}}>🖨 Histórico completo</div>}
        {cpfPaciente&&<div onClick={()=>{setPendenciasSel(new Set());setLinkGrupo(null);setShowPendencias(true);}} style={{padding:"9px 14px",background:pendenciasCount>0?"#C62828":"#fff",border:"1.5px solid "+(pendenciasCount>0?"#C62828":"#2E7D32"),color:pendenciasCount>0?"#fff":"#2E7D32",borderRadius:20,fontSize:12,fontWeight:700,cursor:"pointer",whiteSpace:"nowrap"}}>⚠️ Assinaturas pendentes{pendenciasCount>0?" · "+pendenciasCount:""}</div>}
      </div>

      {showFalta && (
        <div className="no-print" style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.4)",zIndex:200,display:"flex",alignItems:"flex-start",justifyContent:"center",overflowY:"auto",padding:"20px 12px"}}>
          <div style={{background:"#fff",borderRadius:8,padding:20,maxWidth:420,width:"100%",marginTop:20,marginBottom:20}}>
            <div style={{fontSize:15,fontWeight:700,color:"#2A1538",marginBottom:14}}>{editandoFaltaKey?"Editar falta":"Registrar falta"} — {p1.nome||"paciente sem nome"}</div>

            <label style={{fontSize:10,fontWeight:700,color:GOLD_DARK,textTransform:"uppercase"}}>Data</label>
            <input type="date" value={faltaData} onChange={e=>setFaltaData(e.target.value)} style={{width:"100%",padding:"12px 10px",border:"1px solid "+BORDER,borderRadius:4,fontSize:16,marginTop:4,marginBottom:16,fontFamily:"inherit",boxSizing:"border-box"}}/>

            <label style={{fontSize:10,fontWeight:700,color:GOLD_DARK,textTransform:"uppercase"}}>O que aconteceu</label>
            <div style={{display:"flex",gap:8,marginTop:6,marginBottom:16}}>
              <div onClick={()=>setFaltaOcorrencia("faltou")} style={{flex:1,padding:"9px 8px",borderRadius:4,fontSize:11,fontWeight:700,cursor:"pointer",textAlign:"center",border:"1.5px solid #C62828",background:faltaOcorrencia==="faltou"?"#C62828":"#fff",color:faltaOcorrencia==="faltou"?"#fff":"#C62828"}}>Faltou</div>
              <div onClick={()=>setFaltaOcorrencia("remarcou")} style={{flex:1,padding:"9px 8px",borderRadius:4,fontSize:11,fontWeight:700,cursor:"pointer",textAlign:"center",border:"1.5px solid #C62828",background:faltaOcorrencia==="remarcou"?"#C62828":"#fff",color:faltaOcorrencia==="remarcou"?"#fff":"#C62828"}}>Remarcou</div>
            </div>

            <label style={{fontSize:10,fontWeight:700,color:GOLD_DARK,textTransform:"uppercase"}}>Consulta estava confirmada previamente?</label>
            <div style={{display:"flex",gap:8,marginTop:6,marginBottom:16}}>
              <div onClick={()=>setFaltaConfirmou(true)} style={{flex:1,padding:"9px 8px",borderRadius:4,fontSize:11,fontWeight:700,cursor:"pointer",textAlign:"center",border:"1.5px solid "+PURPLE,background:faltaConfirmou===true?PURPLE:"#fff",color:faltaConfirmou===true?"#fff":PURPLE}}>Sim</div>
              <div onClick={()=>setFaltaConfirmou(false)} style={{flex:1,padding:"9px 8px",borderRadius:4,fontSize:11,fontWeight:700,cursor:"pointer",textAlign:"center",border:"1.5px solid "+PURPLE,background:faltaConfirmou===false?PURPLE:"#fff",color:faltaConfirmou===false?"#fff":PURPLE}}>Não</div>
            </div>

            <label style={{fontSize:10,fontWeight:700,color:GOLD_DARK,textTransform:"uppercase"}}>Antecedência do aviso</label>
            <div style={{display:"flex",gap:8,marginTop:6,marginBottom:8}}>
              <div onClick={()=>setFaltaAntecedencia("mais24")} style={{flex:1,padding:"9px 8px",borderRadius:4,fontSize:11,fontWeight:700,cursor:"pointer",textAlign:"center",border:"1.5px solid "+GOLD_DARK,background:faltaAntecedencia==="mais24"?GOLD_DARK:"#fff",color:faltaAntecedencia==="mais24"?"#fff":GOLD_DARK}}>Mais de 24h</div>
              <div onClick={()=>setFaltaAntecedencia("menos24")} style={{flex:1,padding:"9px 8px",borderRadius:4,fontSize:11,fontWeight:700,cursor:"pointer",textAlign:"center",border:"1.5px solid "+GOLD_DARK,background:faltaAntecedencia==="menos24"?GOLD_DARK:"#fff",color:faltaAntecedencia==="menos24"?"#fff":GOLD_DARK}}>Menos de 24h / sem aviso</div>
            </div>
            {faltaAntecedencia && (
              <div style={{fontSize:11,fontWeight:600,marginBottom:16,color:faltaAntecedencia==="menos24"?"#C62828":"#2E7D32"}}>
                {faltaAntecedencia==="menos24" ? "→ Sujeito a ônus para paciente de convênio." : "→ Sem ônus para paciente de convênio."}
              </div>
            )}

            <label style={{fontSize:10,fontWeight:700,color:GOLD_DARK,textTransform:"uppercase"}}>Responsável</label>
            <select value={faltaDentista} onChange={e=>setFaltaDentista(e.target.value)} style={{width:"100%",padding:"12px 10px",border:"1px solid "+BORDER,borderRadius:4,fontSize:14,marginTop:4,marginBottom:16,fontFamily:"inherit",boxSizing:"border-box",background:"#fff"}}>
              <option value="">Selecione...</option>
              {equipe.map(m=><option key={m.nome} value={m.nome}>{m.nome}</option>)}
            </select>

            <label style={{fontSize:10,fontWeight:700,color:GOLD_DARK,textTransform:"uppercase"}}>Assinatura de quem atendeu</label>
            <div style={{marginTop:4,marginBottom:16}}><AssinaturaCanvas value={faltaAssinatura} onChange={setFaltaAssinatura}/></div>

            <div onClick={()=>setFaltaPedirAssPaciente(!faltaPedirAssPaciente)} style={{display:"flex",alignItems:"center",gap:10,cursor:"pointer",padding:"6px 4px",marginBottom:faltaPedirAssPaciente?10:16}}>
              <div style={{width:20,height:20,borderRadius:4,border:"2px solid "+(faltaPedirAssPaciente?"#C62828":BORDER),background:faltaPedirAssPaciente?"#C62828":"#fff",display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0}}>
                {faltaPedirAssPaciente&&<span style={{color:"#fff",fontSize:13,fontWeight:900}}>✓</span>}
              </div>
              <div style={{fontSize:13,fontWeight:700,color:faltaPedirAssPaciente?"#C62828":"#2A1538"}}>Também pedir assinatura do paciente (opcional)</div>
            </div>

            {faltaPedirAssPaciente && (
              <div style={{marginBottom:16,padding:"12px 14px",background:"#FDF4F4",border:"1px solid #C62828",borderRadius:6}}>
                <div style={{display:"flex",gap:8,marginBottom:10}}>
                  <div onClick={()=>setFaltaModoAssPaciente("presencial")} style={{flex:1,textAlign:"center",padding:"9px 7px",borderRadius:4,fontSize:12,fontWeight:700,cursor:"pointer",background:faltaModoAssPaciente==="presencial"?"#C62828":"#fff",color:faltaModoAssPaciente==="presencial"?"#fff":"#C62828"}}>Assinar agora</div>
                  <div onClick={()=>setFaltaModoAssPaciente("link")} style={{flex:1,textAlign:"center",padding:"9px 7px",borderRadius:4,fontSize:12,fontWeight:700,cursor:"pointer",background:faltaModoAssPaciente==="link"?"#C62828":"#fff",color:faltaModoAssPaciente==="link"?"#fff":"#C62828"}}>Enviar link depois</div>
                </div>
                {faltaModoAssPaciente==="presencial" ? (
                  <AssinaturaCanvas value={faltaAssPaciente} onChange={setFaltaAssPaciente}/>
                ) : (
                  <div style={{fontSize:11,color:"#9A8060",lineHeight:1.5}}>Depois de salvar, essa falta entra na Central de Pendências — gere o link por lá quando o paciente puder assinar.</div>
                )}
              </div>
            )}

            <div style={{display:"flex",gap:10}}>
              <div onClick={()=>{setShowFalta(false);resetFalta();}} style={{flex:1,padding:"14px",textAlign:"center",border:"1px solid "+BORDER,borderRadius:4,fontSize:13,fontWeight:700,color:"#9A8060",cursor:"pointer"}}>Cancelar</div>
              <div onClick={registrarFalta} style={{flex:1,padding:"14px",textAlign:"center",background:faltaSalvando?"#ccc":"#C62828",color:"#fff",borderRadius:4,fontSize:13,fontWeight:700,cursor:faltaSalvando?"default":"pointer"}}>{faltaSalvando?"Salvando...":(editandoFaltaKey?"Salvar alterações":"Confirmar")}</div>
            </div>
          </div>
        </div>
      )}

      {showPendencias && (
        <div className="no-print" style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.4)",zIndex:200,display:"flex",alignItems:"flex-start",justifyContent:"center",overflowY:"auto",padding:"20px 12px"}}>
          <div style={{background:"#fff",borderRadius:8,padding:20,maxWidth:460,width:"100%",marginTop:20,marginBottom:20}}>
            <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:6}}>
              <div style={{fontSize:15,fontWeight:700,color:"#2A1538"}}>Central de Pendências — {p1.nome||"paciente sem nome"}</div>
              <span onClick={()=>setShowPendencias(false)} style={{cursor:"pointer",color:"#9A8060",fontSize:20,lineHeight:1}}>✕</span>
            </div>
            <div style={{fontSize:11,color:"#9A8060",marginBottom:14}}>Selecione o que ainda está aguardando assinatura. Marcando mais de um, gera um único link — o paciente vê tudo junto e assina uma vez só.</div>

            {(()=>{
              const pendentes = (entradas||[]).filter(e=>e.statusPaciente==="pendente");
              if(pendentes.length===0) return <div style={{fontSize:12,color:"#9A8060",textAlign:"center",padding:20}}>Nenhuma pendência de assinatura no momento.</div>;
              return pendentes.map(e=>(
                <div key={e._key} onClick={()=>togglePendencia(e._key)} style={{display:"flex",alignItems:"flex-start",gap:10,padding:"10px 8px",borderBottom:"1px solid "+BORDER,cursor:"pointer"}}>
                  <div style={{width:20,height:20,borderRadius:4,border:"2px solid "+(pendenciasSel.has(e._key)?"#2E7D32":BORDER),background:pendenciasSel.has(e._key)?"#2E7D32":"#fff",display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0,marginTop:2}}>
                    {pendenciasSel.has(e._key)&&<span style={{color:"#fff",fontSize:13,fontWeight:900}}>✓</span>}
                  </div>
                  <div style={{flex:1,minWidth:0}}>
                    <div style={{fontSize:11,fontWeight:700,color:e.tipo==="pagamento"?"#2E7D32":GOLD_DARK}}>{dataFmt(e.data)} · {e.tipo==="pagamento"?("Pagamento — "+fmt(e.valor||0)):"Atendimento"}</div>
                    <div style={{fontSize:12,color:"#5C4A2A",marginTop:2,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{e.descricao}</div>
                  </div>
                </div>
              ));
            })()}

            {!linkGrupo ? (
              <div onClick={gerarLinkGrupo} style={{marginTop:16,padding:"13px 16px",textAlign:"center",background:gerandoGrupo?"#ccc":"#2E7D32",color:"#fff",borderRadius:6,fontSize:13,fontWeight:700,cursor:gerandoGrupo?"default":"pointer"}}>{gerandoGrupo?"Gerando...":"Gerar link"+(pendenciasSel.size>1?" agrupado":"")}</div>
            ) : (
              <div style={{marginTop:16}}>
                <div style={{padding:"10px 12px",background:"#fff",border:"1px solid "+BORDER,borderRadius:3,fontSize:11,wordBreak:"break-all",color:GOLD_DARK,fontWeight:500,marginBottom:8}}>{linkGrupo}</div>
                <div onClick={copiarLinkGrupo} style={{padding:"13px 16px",textAlign:"center",background:"#F3EDF6",border:"1.5px solid "+PURPLE,borderRadius:6,fontSize:13,color:PURPLE,fontWeight:700,cursor:"pointer"}}>📋 Copiar link</div>
              </div>
            )}
          </div>
        </div>
      )}

      {showPagamento && (
        <div className="no-print" style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.4)",zIndex:200,display:"flex",alignItems:"flex-start",justifyContent:"center",overflowY:"auto",padding:"20px 12px"}}>
          <div style={{background:"#fff",borderRadius:8,padding:20,maxWidth:420,width:"100%",marginTop:20,marginBottom:20}}>
            <div style={{fontSize:15,fontWeight:700,color:"#2A1538",marginBottom:14}}>{editandoPagamentoKey?"Editar pagamento":"Registrar pagamento"} — {p1.nome||"paciente sem nome"}</div>

            <label style={{fontSize:10,fontWeight:700,color:GOLD_DARK,textTransform:"uppercase"}}>Data</label>
            <input type="date" value={pagData} onChange={e=>setPagData(e.target.value)} style={{width:"100%",padding:"12px 10px",border:"1px solid "+BORDER,borderRadius:4,fontSize:16,marginTop:4,marginBottom:16,fontFamily:"inherit",boxSizing:"border-box"}}/>

            <label style={{fontSize:10,fontWeight:700,color:GOLD_DARK,textTransform:"uppercase"}}>Valor recebido</label>
            <div style={{display:"flex",alignItems:"center",gap:6,marginTop:4,marginBottom:16}}>
              <span style={{fontSize:16,color:"#5C4A2A",fontWeight:700}}>R$</span>
              <input value={pagValor} onChange={e=>setPagValor(e.target.value)} inputMode="decimal" placeholder="0,00" style={{flex:1,padding:"12px 10px",border:"1px solid "+BORDER,borderRadius:4,fontSize:16,fontFamily:"inherit",boxSizing:"border-box"}}/>
            </div>

            <label style={{fontSize:10,fontWeight:700,color:GOLD_DARK,textTransform:"uppercase"}}>Forma de pagamento</label>
            <div style={{display:"flex",gap:6,flexWrap:"wrap",marginTop:6,marginBottom:16}}>
              {[["dinheiro","Dinheiro"],["pix","PIX"],["debito","Débito"],["credito","Crédito"],["boleto","Boleto"]].map(([k,l])=>(
                <div key={k} onClick={()=>setPagForma(k)} style={{padding:"9px 12px",borderRadius:20,fontSize:11,fontWeight:700,cursor:"pointer",border:"1.5px solid #2E7D32",background:pagForma===k?"#2E7D32":"#fff",color:pagForma===k?"#fff":"#2E7D32"}}>{l}</div>
              ))}
            </div>

            <label style={{fontSize:10,fontWeight:700,color:GOLD_DARK,textTransform:"uppercase"}}>Valor foi para</label>
            <div style={{display:"flex",gap:8,marginTop:6,marginBottom:8}}>
              <div onClick={()=>setPagDestinatario("dentista")} style={{flex:1,padding:"9px 8px",borderRadius:4,fontSize:11,fontWeight:700,cursor:"pointer",textAlign:"center",border:"1.5px solid "+PURPLE,background:pagDestinatario==="dentista"?PURPLE:"#fff",color:pagDestinatario==="dentista"?"#fff":PURPLE}}>Dentista</div>
              <div onClick={()=>setPagDestinatario("clinica")} style={{flex:1,padding:"9px 8px",borderRadius:4,fontSize:11,fontWeight:700,cursor:"pointer",textAlign:"center",border:"1.5px solid "+PURPLE,background:pagDestinatario==="clinica"?PURPLE:"#fff",color:pagDestinatario==="clinica"?"#fff":PURPLE}}>Clínica</div>
            </div>
            <div style={{fontSize:10,color:"#9A8060",marginBottom:16}}>Usado depois para acertar a compensação de 50%/50% entre as partes.</div>

            <label style={{fontSize:10,fontWeight:700,color:GOLD_DARK,textTransform:"uppercase"}}>Observação (opcional)</label>
            <input value={pagObs} onChange={e=>setPagObs(e.target.value)} placeholder="Ex: referente à 1ª parcela do orçamento" style={{width:"100%",padding:"11px 10px",border:"1px solid "+BORDER,borderRadius:4,fontSize:14,marginTop:4,marginBottom:16,fontFamily:"inherit",boxSizing:"border-box"}}/>

            <label style={{fontSize:10,fontWeight:700,color:GOLD_DARK,textTransform:"uppercase"}}>Responsável</label>
            <select value={pagDentista} onChange={e=>setPagDentista(e.target.value)} style={{width:"100%",padding:"12px 10px",border:"1px solid "+BORDER,borderRadius:4,fontSize:14,marginTop:4,marginBottom:16,fontFamily:"inherit",boxSizing:"border-box",background:"#fff"}}>
              <option value="">Selecione...</option>
              {equipe.map(m=><option key={m.nome} value={m.nome}>{m.nome}</option>)}
            </select>

            <label style={{fontSize:10,fontWeight:700,color:GOLD_DARK,textTransform:"uppercase"}}>Assinatura de quem atendeu</label>
            <div style={{marginTop:4,marginBottom:16}}><AssinaturaCanvas value={pagAssDentista} onChange={setPagAssDentista}/></div>

            <label style={{fontSize:10,fontWeight:700,color:GOLD_DARK,textTransform:"uppercase"}}>Assinatura do paciente</label>
            <div style={{fontSize:10,color:"#9A8060",marginTop:4,marginBottom:6}}>Confirma o pagamento — sempre necessária, mesmo que o procedimento do dia já tenha sido assinado.</div>
            <div style={{display:"flex",gap:8,marginTop:6,marginBottom:12}}>
              <div onClick={()=>setPagModoAss("presencial")} style={{flex:1,textAlign:"center",padding:"10px 7px",borderRadius:4,fontSize:12,fontWeight:700,cursor:"pointer",background:pagModoAss==="presencial"?"#2E7D32":"#F4FAF5",color:pagModoAss==="presencial"?"#fff":"#2E7D32"}}>Assinar agora</div>
              <div onClick={()=>setPagModoAss("link")} style={{flex:1,textAlign:"center",padding:"10px 7px",borderRadius:4,fontSize:12,fontWeight:700,cursor:"pointer",background:pagModoAss==="link"?"#2E7D32":"#F4FAF5",color:pagModoAss==="link"?"#fff":"#2E7D32"}}>Enviar link depois</div>
            </div>
            {pagModoAss==="presencial" ? (
              <div style={{marginBottom:16}}><AssinaturaCanvas value={pagAssPaciente} onChange={setPagAssPaciente}/></div>
            ) : (
              <div style={{fontSize:12,color:"#9A8060",marginBottom:16,lineHeight:1.5}}>Depois de salvar, copie o link e mande pelo WhatsApp pro paciente assinar remotamente. Ele verá o valor e a forma de pagamento — nada além disso.</div>
            )}

            <div style={{display:"flex",gap:10}}>
              <div onClick={()=>{setShowPagamento(false);resetPagamento();}} style={{flex:1,padding:"14px",textAlign:"center",border:"1px solid "+BORDER,borderRadius:4,fontSize:13,fontWeight:700,color:"#9A8060",cursor:"pointer"}}>Cancelar</div>
              <div onClick={registrarPagamento} style={{flex:1,padding:"14px",textAlign:"center",background:pagSalvando?"#ccc":"#2E7D32",color:"#fff",borderRadius:4,fontSize:13,fontWeight:700,cursor:pagSalvando?"default":"pointer"}}>{pagSalvando?"Salvando...":(editandoPagamentoKey?"Salvar alterações":"Confirmar")}</div>
            </div>
          </div>
        </div>
      )}

      {showScans && (
        <div className="no-print" style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.4)",zIndex:200,display:"flex",alignItems:"flex-start",justifyContent:"center",overflowY:"auto",padding:"20px 12px"}}>
          <div style={{background:"#fff",borderRadius:8,padding:20,maxWidth:480,width:"100%",marginTop:20,marginBottom:20}}>
            <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:6}}>
              <div style={{fontSize:15,fontWeight:700,color:"#2A1538"}}>Arquivos anexados — {p1.nome||"paciente sem nome"}</div>
              <span onClick={()=>setShowScans(false)} style={{cursor:"pointer",color:"#9A8060",fontSize:20,lineHeight:1}}>✕</span>
            </div>
            <div style={{fontSize:11,color:"#9A8060",marginBottom:14}}>Fotos do prontuário em papel deste paciente, guardadas no Google Drive. As imagens são comprimidas automaticamente antes do envio.</div>

            <label style={{display:"block",textAlign:"center",padding:"16px",border:"2px dashed "+GOLD,borderRadius:6,background:GOLD_PALE,color:GOLD_DARK,fontWeight:700,fontSize:13,cursor:"pointer",marginBottom:16}}>
              {enviandoScans ? scanProgresso||"Enviando..." : "📷 Tirar foto ou escolher imagens"}
              <input type="file" accept="image/*,application/pdf,.doc,.docx" multiple disabled={enviandoScans} onChange={e=>{if(e.target.files&&e.target.files.length)enviarScans(e.target.files);e.target.value="";}} style={{display:"none"}}/>
            </label>

            {scans===null && <div style={{fontSize:12,color:"#9A8060",textAlign:"center",padding:12}}>Carregando...</div>}
            {scans&&scans.length===0 && <div style={{fontSize:12,color:"#9A8060",textAlign:"center",padding:12}}>Nenhuma página anexada ainda.</div>}
            {scans&&scans.length>0 && (
              <div style={{display:"grid",gridTemplateColumns:"repeat(3,1fr)",gap:8}}>
                {scans.map((s,idx)=>(
                  <div key={s.id} style={{position:"relative",border:"1px solid "+BORDER,borderRadius:4,overflow:"hidden",aspectRatio:"1",background:"#F5F2EC"}}>
                    <div style={{position:"absolute",left:0,right:0,bottom:0,zIndex:1,padding:"2px 3px",background:"rgba(0,0,0,0.55)",color:"#fff",fontSize:8,textAlign:"center",pointerEvents:"none"}}>{fmtAnexadoEm(s.createdTime,true)}</div>
                    {!s._previewUrl ? (
                      <div style={{width:"100%",height:"100%",display:"flex",alignItems:"center",justifyContent:"center",fontSize:10,color:"#9A8060"}}>...</div>
                    ) : s._ehImagem ? (
                      <div onClick={()=>setGaleriaIndex(idx)} style={{cursor:"pointer",width:"100%",height:"100%"}}>
                        <img src={s._previewUrl} alt={s.name} style={{width:"100%",height:"100%",objectFit:"cover",display:"block"}}/>
                      </div>
                    ) : (
                      <div onClick={()=>window.open(s._previewUrl,"_blank")} style={{cursor:"pointer",width:"100%",height:"100%",display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",gap:4,padding:6}}>
                        <span style={{fontSize:22}}>📄</span>
                        <span style={{fontSize:8,color:"#9A8060",textAlign:"center",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap",width:"100%"}}>{s.name}</span>
                      </div>
                    )}
                    <div onClick={()=>excluirScanArquivo(s.id)} style={{position:"absolute",top:3,right:3,width:22,height:22,borderRadius:"50%",background:"rgba(0,0,0,0.6)",color:"#fff",display:"flex",alignItems:"center",justifyContent:"center",fontSize:12,cursor:"pointer"}}>✕</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {!cpfPaciente && <div style={{fontSize:12,color:"#9A8060",padding:20,textAlign:"center"}}>Preencha o CPF do paciente na aba Paciente para ver o histórico de visitas.</div>}
      {cpfPaciente && entradas===null && <div style={{fontSize:12,color:"#9A8060",padding:20,textAlign:"center"}}>Carregando histórico...</div>}
      {cpfPaciente && entradas && entradas.length===0 && <div style={{fontSize:12,color:"#9A8060",padding:20,textAlign:"center"}}>Nenhuma visita registrada ainda.</div>}

      {cpfPaciente && entradas && entradas.map(e=>{
        if(e.tipo==="falta") {
          const aberto = !!obsAbertas[e._key];
          return (
            <div key={e._key} style={{background:"#FDF4F4",border:"1px solid "+BORDER,borderLeft:"4px solid #C62828",borderRadius:6,marginBottom:8,overflow:"hidden"}}>
              <div onClick={()=>setObsAbertas(prev=>({...prev,[e._key]:!prev[e._key]}))} style={{display:"flex",alignItems:"center",gap:8,padding:"10px 14px",cursor:"pointer"}}>
                <div style={{fontSize:12,fontWeight:700,color:"#2A1538",flexShrink:0}}>{dataFmt(e.data)}</div>
                <div style={{fontSize:10,fontWeight:700,padding:"2px 10px",borderRadius:12,whiteSpace:"nowrap",background:"#FDEAEA",color:"#C62828"}}>{e.ocorrencia==="remarcou"?"Remarcou":"Faltou"}{e.confirmouAntes?" · confirmada":""}</div>
                {e.antecedencia && <div style={{fontSize:9,fontWeight:700,padding:"2px 8px",borderRadius:12,whiteSpace:"nowrap",background:e.onus?"#FDEAEA":"#E8F5E9",color:e.onus?"#C62828":"#2E7D32"}}>{e.onus?"Com ônus":"Sem ônus"}</div>}
                {e.statusPaciente==="pendente" && <div style={{fontSize:9,fontWeight:700,padding:"2px 8px",borderRadius:12,whiteSpace:"nowrap",background:GOLD_PALE,color:GOLD_DARK}}>Aguardando assinatura</div>}
                {e.statusPaciente==="assinado" && <div style={{fontSize:9,fontWeight:700,padding:"2px 8px",borderRadius:12,whiteSpace:"nowrap",background:"#E8F5E9",color:"#2E7D32"}}>✓ Paciente assinou</div>}
                <div style={{marginLeft:"auto",fontSize:11,color:"#9A8060",flexShrink:0}}>{aberto?"▲":"▼"}</div>
              </div>
              {aberto && (
                <div style={{padding:"0 14px 12px"}}>
                  {e.dentistaResponsavel && <div style={{fontSize:10,fontWeight:700,color:PURPLE,marginBottom:8}}>{e.dentistaResponsavel}</div>}
                  <div style={{display:"flex",gap:16,flexWrap:"wrap",marginBottom:10}}>
                    {e.assinaturaDentista && <div><div style={{fontSize:9,color:"#9A8060",marginBottom:2}}>Assinatura de quem atendeu</div><img src={e.assinaturaDentista} alt="Assinatura dentista" style={{height:36,border:"1px solid "+BORDER,borderRadius:3,background:"#fff"}}/><CarimboAssinatura ts={e.assinadoDentistaEm}/></div>}
                    {e.assinaturaPaciente && <div><div style={{fontSize:9,color:"#9A8060",marginBottom:2}}>Paciente</div><img src={e.assinaturaPaciente} alt="Assinatura paciente" style={{height:36,border:"1px solid "+BORDER,borderRadius:3,background:"#fff"}}/><CarimboAssinatura ts={e.assinadoEm}/></div>}
                  </div>
                  {e.statusPaciente==="pendente" && (
                    <div onClick={()=>copiarLink(e._key)} style={{marginBottom:10,padding:"13px 16px",textAlign:"center",background:"#F3EDF6",border:"1.5px solid "+PURPLE,borderRadius:6,fontSize:13,color:PURPLE,fontWeight:700,cursor:"pointer"}}>🔗 Copiar link para o paciente assinar</div>
                  )}
                  {entradaAssinadaPeloPaciente(e) ? (
<div style={{padding:"10px 12px",background:"#F3EDF6",border:"1px solid "+PURPLE_BORDER,borderRadius:6,fontSize:11,color:PURPLE,lineHeight:1.5}}>🔒 Assinado pelo paciente — registro protegido. Para corrigir, crie uma nova entrada com a informação certa e peça uma nova assinatura.</div>
) : (
<div style={{display:"flex",gap:10,paddingTop:8,borderTop:"1px solid "+BORDER}}>
                    <div onClick={()=>iniciarEdicaoFalta(e)} style={{flex:1,textAlign:"center",padding:"10px",fontSize:12,color:GOLD_DARK,fontWeight:700,cursor:"pointer",background:GOLD_PALE,border:"1.5px solid "+GOLD,borderRadius:6}}>✎ Editar</div>
                    <div onClick={()=>excluirEntrada(e._key)} style={{flex:1,textAlign:"center",padding:"10px",fontSize:12,color:"#C62828",fontWeight:700,cursor:"pointer",background:"#FDEAEA",border:"1.5px solid #C62828",borderRadius:6}}>🗑 Excluir</div>
                  </div>
)}
                </div>
              )}
            </div>
          );
        }
        if(e.tipo==="pagamento") {
          const aberto = !!obsAbertas[e._key];
          return (
            <div key={e._key} style={{background:"#F4FAF5",border:"1px solid "+BORDER,borderLeft:"4px solid #2E7D32",borderRadius:6,marginBottom:8,overflow:"hidden"}}>
              <div onClick={()=>setObsAbertas(prev=>({...prev,[e._key]:!prev[e._key]}))} style={{display:"flex",alignItems:"center",gap:8,padding:"10px 14px",cursor:"pointer"}}>
                <div style={{fontSize:12,fontWeight:700,color:"#2A1538",flexShrink:0}}>{dataFmt(e.data)}</div>
                <div style={{fontSize:10,fontWeight:700,padding:"2px 10px",borderRadius:12,whiteSpace:"nowrap",background:"#E8F5E9",color:"#2E7D32"}}>💰 {fmt(e.valor||0)}</div>
                <div style={{fontSize:9,fontWeight:700,padding:"2px 8px",borderRadius:12,whiteSpace:"nowrap",background:PURPLE_BORDER,color:PURPLE}}>{e.destinatario==="dentista"?"Dentista":"Clínica"}</div>
                {e.statusPaciente!=="assinado" && <div style={{fontSize:9,fontWeight:700,padding:"2px 8px",borderRadius:12,whiteSpace:"nowrap",background:GOLD_PALE,color:GOLD_DARK}}>Aguardando assinatura</div>}
                <div style={{marginLeft:"auto",fontSize:11,color:"#9A8060",flexShrink:0}}>{aberto?"▲":"▼"}</div>
              </div>
              {aberto && (
                <div style={{padding:"0 14px 12px"}}>
                  {e.dentistaResponsavel && <div style={{fontSize:10,fontWeight:700,color:PURPLE,marginBottom:8}}>{e.dentistaResponsavel}</div>}
                  {e.obsInterna && <div style={{fontSize:12,color:"#5C4A2A",lineHeight:1.5,marginBottom:10,padding:"8px 10px",background:"#fff",border:"1px solid "+BORDER,borderRadius:4}}>{e.obsInterna}</div>}
                  <div style={{display:"flex",gap:16,flexWrap:"wrap",marginBottom:10}}>
                    {e.assinaturaDentista && <div><div style={{fontSize:9,color:"#9A8060",marginBottom:2}}>Assinatura de quem atendeu</div><img src={e.assinaturaDentista} alt="Assinatura" style={{height:36,border:"1px solid "+BORDER,borderRadius:3,background:"#fff"}}/><CarimboAssinatura ts={e.assinadoDentistaEm}/></div>}
                    {e.assinaturaPaciente && <div><div style={{fontSize:9,color:"#9A8060",marginBottom:2}}>Paciente</div><img src={e.assinaturaPaciente} alt="Assinatura paciente" style={{height:36,border:"1px solid "+BORDER,borderRadius:3,background:"#fff"}}/><CarimboAssinatura ts={e.assinadoEm}/></div>}
                  </div>
                  {e.statusPaciente!=="assinado" && (
                    <div onClick={()=>copiarLink(e._key)} style={{marginBottom:10,padding:"13px 16px",textAlign:"center",background:"#F3EDF6",border:"1.5px solid "+PURPLE,borderRadius:6,fontSize:13,color:PURPLE,fontWeight:700,cursor:"pointer"}}>🔗 Copiar link para o paciente assinar</div>
                  )}
                  {entradaAssinadaPeloPaciente(e) ? (
<div style={{padding:"10px 12px",background:"#F3EDF6",border:"1px solid "+PURPLE_BORDER,borderRadius:6,fontSize:11,color:PURPLE,lineHeight:1.5}}>🔒 Assinado pelo paciente — registro protegido. Para corrigir, crie uma nova entrada com a informação certa e peça uma nova assinatura.</div>
) : (
<div style={{display:"flex",gap:10,paddingTop:8,borderTop:"1px solid "+BORDER}}>
                    <div onClick={()=>iniciarEdicaoPagamento(e)} style={{flex:1,textAlign:"center",padding:"10px",fontSize:12,color:GOLD_DARK,fontWeight:700,cursor:"pointer",background:GOLD_PALE,border:"1.5px solid "+GOLD,borderRadius:6}}>✎ Editar</div>
                    <div onClick={()=>excluirEntrada(e._key)} style={{flex:1,textAlign:"center",padding:"10px",fontSize:12,color:"#C62828",fontWeight:700,cursor:"pointer",background:"#FDEAEA",border:"1.5px solid #C62828",borderRadius:6}}>🗑 Excluir</div>
                  </div>
)}
                </div>
              )}
            </div>
          );
        }
        return (
        <div key={e._key} style={{background:"#fff",border:"1px solid "+BORDER,borderLeft:"4px solid "+BORDER,borderRadius:6,padding:"14px 16px",marginBottom:10}}>
          <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",marginBottom:6,gap:8}}>
            <div style={{fontSize:13,fontWeight:700,color:"#2A1538"}}>{dataFmt(e.data)}</div>
            <div style={{display:"flex",gap:6,alignItems:"center",flexWrap:"wrap",justifyContent:"flex-end"}}>
              <div style={{fontSize:10,fontWeight:700,padding:"2px 10px",borderRadius:12,whiteSpace:"nowrap",background:e.statusPaciente==="assinado"?"#E8F5E9":GOLD_PALE,color:e.statusPaciente==="assinado"?"#2E7D32":GOLD_DARK}}>
                {e.statusPaciente==="assinado"?"✓ Assinado":"Aguardando assinatura"}
              </div>
              {e.pagamentoPendente && <div style={{fontSize:9,fontWeight:700,padding:"2px 8px",borderRadius:12,whiteSpace:"nowrap",background:"#E8F5E9",color:"#2E7D32"}}>💰 pagamento no link</div>}
            </div>
          </div>
          {e.dentistaResponsavel && <div style={{fontSize:10,fontWeight:700,color:PURPLE,marginBottom:6}}>{e.dentistaResponsavel}</div>}
          <div style={{fontSize:12.5,color:"#5C4A2A",lineHeight:1.5,whiteSpace:"pre-wrap",marginBottom:8}}>{e.descricao}</div>
          <div style={{display:"flex",gap:16,flexWrap:"wrap"}}>
            {e.assinaturaDentista && <div><div style={{fontSize:9,color:"#9A8060",marginBottom:2}}>Quem atendeu</div><img src={e.assinaturaDentista} alt="Assinatura dentista" style={{height:36,border:"1px solid "+BORDER,borderRadius:3,background:"#fff"}}/><CarimboAssinatura ts={e.assinadoDentistaEm}/></div>}
            {e.assinaturaPaciente && <div><div style={{fontSize:9,color:"#9A8060",marginBottom:2}}>Paciente</div><img src={e.assinaturaPaciente} alt="Assinatura paciente" style={{height:36,border:"1px solid "+BORDER,borderRadius:3,background:"#fff"}}/><CarimboAssinatura ts={e.assinadoEm}/></div>}
          </div>
          {e.statusPaciente!=="assinado" && (
            <div onClick={()=>copiarLink(e._key)} style={{marginTop:10,padding:"13px 16px",textAlign:"center",background:"#F3EDF6",border:"1.5px solid "+PURPLE,borderRadius:6,fontSize:13,color:PURPLE,fontWeight:700,cursor:"pointer"}}>🔗 Copiar link para o paciente assinar</div>
          )}
          {e.obsInterna && (
            <div style={{marginTop:10}}>
              <div onClick={()=>setObsAbertas(prev=>({...prev,[e._key]:!prev[e._key]}))} style={{display:"flex",alignItems:"center",gap:8,cursor:"pointer",fontSize:12,fontWeight:700,color:GOLD_DARK,padding:"10px 12px",background:GOLD_PALE,borderRadius:6,border:"1px solid "+GOLD}}>
                <span style={{flex:1}}>🔒 Observação interna</span><span style={{fontSize:11}}>{obsAbertas[e._key]?"▲":"▼"}</span>
              </div>
              {obsAbertas[e._key] && <div style={{marginTop:6,padding:"10px 12px",background:GOLD_PALE,border:"1px solid "+GOLD,borderRadius:4,fontSize:12.5,color:"#5C4A2A",whiteSpace:"pre-wrap"}}>{e.obsInterna}</div>}
            </div>
          )}
          {entradaAssinadaPeloPaciente(e) ? (
<div style={{marginTop:12,padding:"10px 12px",background:"#F3EDF6",border:"1px solid "+PURPLE_BORDER,borderRadius:6,fontSize:11,color:PURPLE,lineHeight:1.5}}>🔒 Assinado pelo paciente — registro protegido. Para corrigir, crie uma nova entrada com a informação certa e peça uma nova assinatura.</div>
) : (
<div style={{display:"flex",gap:10,marginTop:12,paddingTop:12,borderTop:"1px solid "+BORDER}}>
            <div onClick={()=>iniciarEdicao(e)} style={{flex:1,textAlign:"center",padding:"12px 10px",fontSize:13,color:GOLD_DARK,fontWeight:700,cursor:"pointer",background:GOLD_PALE,border:"1.5px solid "+GOLD,borderRadius:6}}>✎ Editar</div>
            <div onClick={()=>excluirEntrada(e._key)} style={{flex:1,textAlign:"center",padding:"12px 10px",fontSize:13,color:"#C62828",fontWeight:700,cursor:"pointer",background:"#FDEAEA",border:"1.5px solid #C62828",borderRadius:6}}>🗑 Excluir</div>
          </div>
)}
        </div>
        );
      })}

      {showNova && (
        <div className="no-print" style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.4)",zIndex:200,display:"flex",alignItems:"flex-start",justifyContent:"center",overflowY:"auto",padding:"20px 12px"}}>
          <div style={{background:"#fff",borderRadius:8,padding:20,maxWidth:480,width:"100%",marginTop:20,marginBottom:20}}>
            <div style={{fontSize:15,fontWeight:700,color:"#2A1538",marginBottom:14}}>{editandoKey?"Editar entrada":"Nova entrada"} — {p1.nome||"paciente sem nome"}</div>

            <label style={{fontSize:10,fontWeight:700,color:GOLD_DARK,textTransform:"uppercase"}}>Data</label>
            <input type="date" value={novaData} onChange={e=>setNovaData(e.target.value)} style={{width:"100%",padding:"12px 10px",border:"1px solid "+BORDER,borderRadius:4,fontSize:16,marginTop:4,marginBottom:14,fontFamily:"inherit",boxSizing:"border-box"}}/>

            <label style={{fontSize:10,fontWeight:700,color:GOLD_DARK,textTransform:"uppercase"}}>O que foi feito</label>
            <textarea spellCheck="true" lang="pt-BR" autoCorrect="on" autoCapitalize="sentences" value={novaDescricao} onChange={e=>setNovaDescricao(e.target.value)} placeholder="Descreva ou dite pelo teclado do celular..." style={{width:"100%",padding:"12px",border:"1px solid "+BORDER,borderRadius:4,fontSize:16,minHeight:100,marginTop:4,marginBottom:16,resize:"vertical",fontFamily:"inherit",boxSizing:"border-box",lineHeight:1.5}}/>

            <label style={{fontSize:10,fontWeight:700,color:GOLD_DARK,textTransform:"uppercase",display:"flex",alignItems:"center",gap:5}}><span>🔒</span> Observação interna (não aparece pro paciente)</label>
            <textarea spellCheck="true" lang="pt-BR" autoCorrect="on" autoCapitalize="sentences" value={novaObsInterna} onChange={e=>setNovaObsInterna(e.target.value)} placeholder="Ex: revisar oclusão no próximo atendimento..." style={{width:"100%",padding:"12px",border:"1px solid "+GOLD,borderRadius:4,fontSize:16,minHeight:70,marginTop:4,marginBottom:16,resize:"vertical",fontFamily:"inherit",boxSizing:"border-box",lineHeight:1.5,background:GOLD_PALE}}/>

            <label style={{fontSize:10,fontWeight:700,color:GOLD_DARK,textTransform:"uppercase"}}>Responsável</label>
            <select value={novoDentistaResp} onChange={e=>setNovoDentistaResp(e.target.value)} style={{width:"100%",padding:"12px 10px",border:"1px solid "+BORDER,borderRadius:4,fontSize:14,marginTop:4,marginBottom:16,fontFamily:"inherit",boxSizing:"border-box",background:"#fff"}}>
              <option value="">Selecione...</option>
              {equipe.map(m=><option key={m.nome} value={m.nome}>{m.nome}</option>)}
            </select>

            <label style={{fontSize:10,fontWeight:700,color:GOLD_DARK,textTransform:"uppercase"}}>Assinatura de quem atendeu</label>
            <div style={{marginTop:4,marginBottom:16}}><AssinaturaCanvas value={assDentista} onChange={setAssDentista}/></div>

            <label style={{fontSize:10,fontWeight:700,color:GOLD_DARK,textTransform:"uppercase"}}>Assinatura do paciente</label>
            <div style={{display:"flex",gap:8,marginTop:6,marginBottom:12}}>
              <div onClick={()=>setModoAssPaciente("presencial")} style={{flex:1,textAlign:"center",padding:"10px 7px",borderRadius:4,fontSize:12,fontWeight:700,cursor:"pointer",background:modoAssPaciente==="presencial"?PURPLE:"#F3EDF6",color:modoAssPaciente==="presencial"?"#fff":PURPLE}}>Assinar agora</div>
              <div onClick={()=>setModoAssPaciente("link")} style={{flex:1,textAlign:"center",padding:"10px 7px",borderRadius:4,fontSize:12,fontWeight:700,cursor:"pointer",background:modoAssPaciente==="link"?PURPLE:"#F3EDF6",color:modoAssPaciente==="link"?"#fff":PURPLE}}>Enviar link depois</div>
            </div>
            {modoAssPaciente==="presencial" ? (
              <div style={{marginBottom:16}}><AssinaturaCanvas value={assPaciente} onChange={setAssPaciente}/></div>
            ) : (
              <div style={{fontSize:12,color:"#9A8060",marginBottom:16,lineHeight:1.5}}>Depois de salvar, você poderá copiar um link e mandar pelo WhatsApp pro paciente assinar. Fica marcado como "Aguardando assinatura" até ele confirmar.</div>
            )}

            {(
              <div style={{marginTop:4,marginBottom:16,paddingTop:14,borderTop:"1px dashed "+BORDER}}>
                <div onClick={()=>setIncluirPagamento(!incluirPagamento)} style={{display:"flex",alignItems:"center",gap:10,cursor:"pointer",padding:"6px 4px"}}>
                  <div style={{width:20,height:20,borderRadius:4,border:"2px solid "+(incluirPagamento?"#2E7D32":BORDER),background:incluirPagamento?"#2E7D32":"#fff",display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0}}>
                    {incluirPagamento&&<span style={{color:"#fff",fontSize:13,fontWeight:900}}>✓</span>}
                  </div>
                  <div style={{fontSize:13,fontWeight:700,color:incluirPagamento?"#2E7D32":"#2A1538"}}>💰 Também registrar pagamento nesta visita</div>
                </div>

                {incluirPagamento && (
                  <div style={{marginTop:10,padding:"12px 14px",background:"#F4FAF5",border:"1px solid #2E7D32",borderRadius:6}}>
                    <label style={{fontSize:10,fontWeight:700,color:"#2E7D32",textTransform:"uppercase"}}>Valor recebido</label>
                    <div style={{display:"flex",alignItems:"center",gap:6,marginTop:4,marginBottom:14}}>
                      <span style={{fontSize:16,color:"#5C4A2A",fontWeight:700}}>R$</span>
                      <input value={pagValor} onChange={e=>setPagValor(e.target.value)} inputMode="decimal" placeholder="0,00" style={{flex:1,padding:"11px 10px",border:"1px solid "+BORDER,borderRadius:4,fontSize:16,fontFamily:"inherit",boxSizing:"border-box",background:"#fff"}}/>
                    </div>

                    <label style={{fontSize:10,fontWeight:700,color:"#2E7D32",textTransform:"uppercase"}}>Forma de pagamento</label>
                    <div style={{display:"flex",gap:6,flexWrap:"wrap",marginTop:6,marginBottom:14}}>
                      {[["dinheiro","Dinheiro"],["pix","PIX"],["debito","Débito"],["credito","Crédito"],["boleto","Boleto"]].map(([k,l])=>(
                        <div key={k} onClick={()=>setPagForma(k)} style={{padding:"8px 11px",borderRadius:20,fontSize:11,fontWeight:700,cursor:"pointer",border:"1.5px solid #2E7D32",background:pagForma===k?"#2E7D32":"#fff",color:pagForma===k?"#fff":"#2E7D32"}}>{l}</div>
                      ))}
                    </div>

                    <label style={{fontSize:10,fontWeight:700,color:"#2E7D32",textTransform:"uppercase"}}>Valor foi para</label>
                    <div style={{display:"flex",gap:8,marginTop:6,marginBottom:6}}>
                      <div onClick={()=>setPagDestinatario("dentista")} style={{flex:1,padding:"9px 8px",borderRadius:4,fontSize:11,fontWeight:700,cursor:"pointer",textAlign:"center",border:"1.5px solid "+PURPLE,background:pagDestinatario==="dentista"?PURPLE:"#fff",color:pagDestinatario==="dentista"?"#fff":PURPLE}}>Dentista</div>
                      <div onClick={()=>setPagDestinatario("clinica")} style={{flex:1,padding:"9px 8px",borderRadius:4,fontSize:11,fontWeight:700,cursor:"pointer",textAlign:"center",border:"1.5px solid "+PURPLE,background:pagDestinatario==="clinica"?PURPLE:"#fff",color:pagDestinatario==="clinica"?"#fff":PURPLE}}>Clínica</div>
                    </div>
                    <div style={{fontSize:9,color:"#9A8060",marginBottom:12}}>Usado depois para acertar a compensação de 50%/50% entre as partes.</div>

                    <label style={{fontSize:10,fontWeight:700,color:"#2E7D32",textTransform:"uppercase"}}>Observação (opcional)</label>
                    <input value={pagObs} onChange={e=>setPagObs(e.target.value)} placeholder="Ex: referente à 1ª parcela do orçamento" style={{width:"100%",padding:"10px",border:"1px solid "+BORDER,borderRadius:4,fontSize:13,marginTop:4,fontFamily:"inherit",boxSizing:"border-box",background:"#fff"}}/>

                    <div style={{fontSize:9,color:"#9A8060",marginTop:10}}>{modoAssPaciente==="presencial" ? "Usa a mesma assinatura do dentista e do paciente já coletadas acima — não pede uma segunda." : "O paciente verá o valor e a forma de pagamento junto com o atendimento no link, e confirma tudo com uma única assinatura."}</div>
                  </div>
                )}
              </div>
            )}

            <div style={{display:"flex",gap:10}}>
              <div onClick={()=>{setShowNova(false);resetForm();}} style={{flex:1,padding:"14px",textAlign:"center",border:"1px solid "+BORDER,borderRadius:4,fontSize:13,fontWeight:700,color:"#9A8060",cursor:"pointer"}}>Cancelar</div>
              <div onClick={salvarEntrada} style={{flex:1,padding:"14px",textAlign:"center",background:salvando?"#ccc":GOLD_DARK,color:"#fff",borderRadius:4,fontSize:13,fontWeight:700,cursor:salvando?"default":"pointer"}}>{salvando?"Salvando...":(editandoKey?"Salvar alterações":"Salvar entrada")}</div>
            </div>
          </div>
        </div>
      )}
      {galeriaIndex!==null && scans && (
        <div className="no-print" style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.92)",zIndex:400,display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center"}}>
          <div onClick={()=>{setGaleriaIndex(null);setGaleriaZoom(false);}} style={{position:"absolute",top:16,right:20,color:"#fff",fontSize:26,cursor:"pointer"}}>✕</div>
          <div style={{position:"absolute",top:18,left:20,color:"#fff",fontSize:13}}>{galeriaIndex+1} / {scans.length}</div>
            {fmtAnexadoEm(scans[galeriaIndex]?.createdTime) && <div style={{position:"absolute",top:20,left:0,right:0,textAlign:"center",color:"#fff",fontSize:12,pointerEvents:"none"}}>{fmtAnexadoEm(scans[galeriaIndex].createdTime)}</div>}
          {!galeriaZoom && galeriaIndex>0 && <div onClick={()=>{setGaleriaIndex(galeriaIndex-1);setGaleriaZoom(false);}} style={{position:"absolute",left:10,top:"50%",transform:"translateY(-50%)",color:"#fff",fontSize:34,cursor:"pointer",padding:10}}>‹</div>}
          {scans[galeriaIndex]?._previewUrl && (
            <div style={{width:"100%",height:"100%",overflow:galeriaZoom?"auto":"hidden",display:"flex",alignItems:galeriaZoom?"flex-start":"center",justifyContent:galeriaZoom?"flex-start":"center"}}>
              <img onClick={()=>setGaleriaZoom(!galeriaZoom)} src={scans[galeriaIndex]._previewUrl} alt="" style={galeriaZoom?{width:"220%",maxWidth:"none",cursor:"zoom-out"}:{maxWidth:"92vw",maxHeight:"85vh",objectFit:"contain",cursor:"zoom-in"}}/>
            </div>
          )}
          {!galeriaZoom && galeriaIndex<scans.length-1 && <div onClick={()=>{setGaleriaIndex(galeriaIndex+1);setGaleriaZoom(false);}} style={{position:"absolute",right:10,top:"50%",transform:"translateY(-50%)",color:"#fff",fontSize:34,cursor:"pointer",padding:10}}>›</div>}
        </div>
      )}
    </div>
  );
}

// Página pública /v/[id] — o paciente assina pelo celular, sem login.
function AssinaturaVisitaPublica({visitaId}) {
  const [entrada, setEntrada] = React.useState(undefined); // undefined=carregando, null=não encontrado
  const [assinatura, setAssinatura] = React.useState("");
  const [enviando, setEnviando] = React.useState(false);
  const [enviado, setEnviado] = React.useState(false);
  const [assinadoEm, setAssinadoEm] = React.useState(null);
  const [erro, setErro] = React.useState("");

  const dataFmt = d => d ? new Date(d+"T12:00:00").toLocaleDateString("pt-BR") : "—";

  React.useEffect(()=>{
    onFirebaseReady(()=>{
      _fbDb.ref(PRONTUARIO_FB_PATH+"/"+visitaId).once("value").then(snap=>{
        setEntrada(snap.val());
      }).catch(()=>setEntrada(null));
    });
  },[visitaId]);

  const enviar = () => {
    if(!assinatura) { setErro("Assine no campo acima antes de enviar."); return; }
    setErro("");
    setEnviando(true);
    const pend = entrada.pagamentoPendente;
    const nomesForma = {dinheiro:"Dinheiro",pix:"PIX",debito:"Cartão de débito",credito:"Cartão de crédito",boleto:"Boleto"};
    const criarPagamento = (ts) => {
      if(!pend) return Promise.resolve();
      const descricaoPag = "Pagamento de "+fmt(pend.valor||0)+" via "+(nomesForma[pend.forma]||pend.forma)+" — repassado para "+(pend.destinatario==="dentista"?"o dentista":"a clínica")+".";
      const camposPag = {
        cpfPaciente: entrada.cpfPaciente, nomePaciente: entrada.nomePaciente||"", data: entrada.data, descricao: descricaoPag,
        tipo:"pagamento", valor: pend.valor, forma: pend.forma, destinatario: pend.destinatario,
        obsInterna: pend.obsInterna||"", dentistaResponsavel: entrada.dentistaResponsavel,
        assinaturaDentista: entrada.assinaturaDentista, assinadoDentistaEm: entrada.assinadoDentistaEm||null, assinaturaPaciente: assinatura,
        statusPaciente: "assinado", criadoEm: new Date().toISOString(),
        assinadoEm: ts || window.firebase.database.ServerValue.TIMESTAMP,
      };
      const keyPag = _fbDb.ref(PRONTUARIO_FB_PATH).push().key;
      return _fbDb.ref(PRONTUARIO_FB_PATH+"/"+keyPag).set(camposPag);
    };
    // Carimbo de data/hora gravado pelo servidor (não pelo relógio do celular do paciente);
    // lido de volta em seguida para o pagamento vinculado usar exatamente o mesmo instante.
    const refEntrada = _fbDb.ref(PRONTUARIO_FB_PATH+"/"+visitaId);
    refEntrada.update({assinaturaPaciente:assinatura, statusPaciente:"assinado", pagamentoPendente:null, assinadoEm:window.firebase.database.ServerValue.TIMESTAMP})
      .then(()=>refEntrada.child("assinadoEm").once("value"))
      .then(snap=>{ const ts = snap.val(); setAssinadoEm(ts); return criarPagamento(ts); })
      .then(()=>{
        setEnviando(false); setEnviado(true);
      }).catch(e=>{ setEnviando(false); setErro("Erro ao enviar: "+e.message); });
  };

  if(entrada===undefined) return <div style={{padding:40,textAlign:"center",fontFamily:"inherit"}}>Carregando...</div>;
  if(entrada===null) return <div style={{padding:40,textAlign:"center",fontFamily:"inherit"}}>Link não encontrado ou expirado.</div>;

  if(enviado || entrada.statusPaciente==="assinado") {
    return (
      <div style={{minHeight:"100vh",display:"flex",alignItems:"center",justifyContent:"center",background:CREAM,padding:20,fontFamily:"inherit"}}>
        <div style={{textAlign:"center"}}>
          <div style={{fontSize:40,marginBottom:10}}>✓</div>
          <div style={{fontSize:16,fontWeight:700,color:"#2A1538"}}>Assinatura confirmada!</div>
          <div style={{fontSize:13,color:"#9A8060",marginTop:6}}>Obrigado, {entrada.nomePaciente}.</div>
          {fmtAssinadoEm(assinadoEm||entrada.assinadoEm) && <div style={{fontSize:11,color:"#9A8060",marginTop:6}}>{fmtAssinadoEm(assinadoEm||entrada.assinadoEm)}</div>}
        </div>
      </div>
    );
  }

  return (
    <div style={{minHeight:"100vh",background:CREAM,padding:"24px 16px",fontFamily:"inherit"}}>
      <div style={{maxWidth:420,margin:"0 auto",background:"#fff",borderRadius:8,padding:22,border:"1px solid "+BORDER}}>
        <div style={{fontSize:11,letterSpacing:2,textTransform:"uppercase",color:PURPLE,fontWeight:700,marginBottom:4}}>Íntegra Clínica Odontológica</div>
        <div style={{fontSize:17,fontWeight:700,color:"#2A1538",marginBottom:14}}>Confirmação de atendimento</div>
        <div style={{fontSize:13,color:"#5C4A2A",marginBottom:4}}><b>Paciente:</b> {entrada.nomePaciente}</div>
        <div style={{fontSize:13,color:"#5C4A2A",marginBottom:14}}><b>Data:</b> {dataFmt(entrada.data)}</div>
        {entrada.tipo==="pagamento" ? (()=>{
          const nomesForma = {dinheiro:"Dinheiro",pix:"PIX",debito:"Cartão de débito",credito:"Cartão de crédito",boleto:"Boleto"};
          return (
            <div style={{marginBottom:18}}>
              <div style={{fontSize:11,fontWeight:700,color:"#2E7D32",textTransform:"uppercase",marginBottom:6}}>Pagamento a confirmar</div>
              <div style={{fontSize:13,color:"#2A1538",background:"#F4FAF5",border:"1px solid #2E7D32",padding:"10px 12px",borderRadius:4}}>
                <div><b>Valor:</b> {fmt(entrada.valor||0)}</div>
                <div style={{marginTop:2}}><b>Forma:</b> {nomesForma[entrada.forma]||entrada.forma}</div>
              </div>
            </div>
          );
        })() : entrada.tipo==="falta" ? (
          <div style={{marginBottom:18}}>
            <div style={{fontSize:11,fontWeight:700,color:"#C62828",textTransform:"uppercase",marginBottom:6}}>A confirmar</div>
            <div style={{fontSize:13,color:"#2A1538",background:"#FDEAEA",border:"1px solid #C62828",padding:"10px 12px",borderRadius:4}}>{entrada.ocorrencia==="remarcou"?"Remarcação da consulta.":"Falta na consulta."}</div>
          </div>
        ) : (
          <React.Fragment>
            <div style={{fontSize:11,fontWeight:700,color:GOLD_DARK,textTransform:"uppercase",marginBottom:6}}>Hoje foram realizados:</div>
            <div style={{fontSize:13,color:"#2A1538",background:GOLD_PALE,padding:"10px 12px",borderRadius:4,marginBottom:entrada.pagamentoPendente?12:18,whiteSpace:"pre-wrap"}}>{entrada.descricao}</div>
            {entrada.pagamentoPendente && (()=>{
              const nomesForma = {dinheiro:"Dinheiro",pix:"PIX",debito:"Cartão de débito",credito:"Cartão de crédito",boleto:"Boleto"};
              const pend = entrada.pagamentoPendente;
              return (
                <div style={{marginBottom:18}}>
                  <div style={{fontSize:11,fontWeight:700,color:"#2E7D32",textTransform:"uppercase",marginBottom:6}}>Pagamento a confirmar</div>
                  <div style={{fontSize:13,color:"#2A1538",background:"#F4FAF5",border:"1px solid #2E7D32",padding:"10px 12px",borderRadius:4}}>
                    <div><b>Valor:</b> {fmt(pend.valor||0)}</div>
                    <div style={{marginTop:2}}><b>Forma:</b> {nomesForma[pend.forma]||pend.forma}</div>
                  </div>
                </div>
              );
            })()}
          </React.Fragment>
        )}
        <div style={{fontSize:12,color:"#5C4A2A",marginBottom:8}}>Confirme com sua assinatura abaixo:</div>
        <AssinaturaCanvas value={assinatura} onChange={setAssinatura}/>
        {erro && <div style={{fontSize:11,color:"#C62828",marginTop:8}}>{erro}</div>}
        <div onClick={enviar} style={{marginTop:16,padding:"12px",textAlign:"center",background:enviando?"#ccc":GOLD_DARK,color:"#fff",borderRadius:4,fontSize:13,fontWeight:700,cursor:enviando?"default":"pointer"}}>{enviando?"Enviando...":"Confirmar assinatura"}</div>
      </div>
    </div>
  );
}

// Assinatura de um grupo de pendências — mesma assinatura confirma várias entradas de uma vez.
function AssinaturaGrupoPublica({groupId}) {
  const [grupo, setGrupo] = React.useState(undefined); // undefined=carregando, null=não encontrado
  const [entradas, setEntradas] = React.useState(null);
  const [assinatura, setAssinatura] = React.useState("");
  const [enviando, setEnviando] = React.useState(false);
  const [enviado, setEnviado] = React.useState(false);
  const [assinadoEm, setAssinadoEm] = React.useState(null);
  const [erro, setErro] = React.useState("");

  const dataFmt = d => d ? new Date(d+"T12:00:00").toLocaleDateString("pt-BR") : "—";

  React.useEffect(()=>{
    onFirebaseReady(async ()=>{
      try {
        const snap = await _fbDb.ref(GRUPO_ASSINATURA_FB_PATH+"/"+groupId).once("value");
        const g = snap.val();
        if(!g || !g.chaves || !g.chaves.length) { setGrupo(null); return; }
        setGrupo(g);
        const lista = await Promise.all(g.chaves.map(async k=>{
          const s = await _fbDb.ref(PRONTUARIO_FB_PATH+"/"+k).once("value");
          return {...s.val(), _key:k};
        }));
        setEntradas(lista.filter(Boolean));
      } catch(e) { setGrupo(null); }
    });
  },[groupId]);

  const enviar = () => {
    if(!assinatura) { setErro("Assine no campo acima antes de enviar."); return; }
    if(!entradas || !entradas.length) { setErro("Nenhuma pendência encontrada."); return; }
    setErro("");
    setEnviando(true);
    const nomesForma = {dinheiro:"Dinheiro",pix:"PIX",debito:"Cartão de débito",credito:"Cartão de crédito",boleto:"Boleto"};
    const montarOperacoes = (ts) => entradas.map(entrada => {
      const pend = entrada.pagamentoPendente;
      const criarPagamento = () => {
        if(!pend) return Promise.resolve();
        const descricaoPag = "Pagamento de "+fmt(pend.valor||0)+" via "+(nomesForma[pend.forma]||pend.forma)+" — repassado para "+(pend.destinatario==="dentista"?"o dentista":"a clínica")+".";
        const camposPag = {
          cpfPaciente: entrada.cpfPaciente, nomePaciente: entrada.nomePaciente||"", data: entrada.data, descricao: descricaoPag,
          tipo:"pagamento", valor: pend.valor, forma: pend.forma, destinatario: pend.destinatario,
          obsInterna: pend.obsInterna||"", dentistaResponsavel: entrada.dentistaResponsavel,
          assinaturaDentista: entrada.assinaturaDentista, assinadoDentistaEm: entrada.assinadoDentistaEm||null, assinaturaPaciente: assinatura,
          statusPaciente: "assinado", criadoEm: new Date().toISOString(),
          assinadoEm: ts,
        };
        const keyPag = _fbDb.ref(PRONTUARIO_FB_PATH).push().key;
        return _fbDb.ref(PRONTUARIO_FB_PATH+"/"+keyPag).set(camposPag);
      };
      return _fbDb.ref(PRONTUARIO_FB_PATH+"/"+entrada._key).update({assinaturaPaciente:assinatura, statusPaciente:"assinado", pagamentoPendente:null, assinadoEm:ts}).then(criarPagamento);
    });
    // Um único carimbo de data/hora do servidor para todos os itens assinados de uma vez.
    const refCarimbo = _fbDb.ref(GRUPO_ASSINATURA_FB_PATH+"/"+groupId+"/assinadoEm");
    refCarimbo.set(window.firebase.database.ServerValue.TIMESTAMP)
      .then(()=>refCarimbo.once("value"))
      .then(snap=>{ const ts = snap.val(); setAssinadoEm(ts); return Promise.all(montarOperacoes(ts)); })
      .then(()=>{
        setEnviando(false); setEnviado(true);
      }).catch(e=>{ setEnviando(false); setErro("Erro ao enviar: "+e.message); });
  };

  if(grupo===undefined) return <div style={{padding:40,textAlign:"center",fontFamily:"inherit"}}>Carregando...</div>;
  if(grupo===null || !entradas) return <div style={{padding:40,textAlign:"center",fontFamily:"inherit"}}>Link não encontrado ou expirado.</div>;

  const jaAssinado = entradas.length>0 && entradas.every(e=>e.statusPaciente==="assinado");
  if(enviado || jaAssinado) {
    return (
      <div style={{minHeight:"100vh",display:"flex",alignItems:"center",justifyContent:"center",background:CREAM,padding:20,fontFamily:"inherit"}}>
        <div style={{textAlign:"center"}}>
          <div style={{fontSize:40,marginBottom:10}}>✓</div>
          <div style={{fontSize:16,fontWeight:700,color:"#2A1538"}}>Assinatura confirmada!</div>
          <div style={{fontSize:13,color:"#9A8060",marginTop:6}}>Obrigado, {entradas[0]?.nomePaciente}.</div>
          {fmtAssinadoEm(assinadoEm||(entradas.find(e=>e.assinadoEm)||{}).assinadoEm) && <div style={{fontSize:11,color:"#9A8060",marginTop:6}}>{fmtAssinadoEm(assinadoEm||(entradas.find(e=>e.assinadoEm)||{}).assinadoEm)}</div>}
        </div>
      </div>
    );
  }

  return (
    <div style={{minHeight:"100vh",background:CREAM,padding:"24px 16px",fontFamily:"inherit"}}>
      <div style={{maxWidth:420,margin:"0 auto",background:"#fff",borderRadius:8,padding:22,border:"1px solid "+BORDER}}>
        <div style={{fontSize:11,letterSpacing:2,textTransform:"uppercase",color:PURPLE,fontWeight:700,marginBottom:4}}>Íntegra Clínica Odontológica</div>
        <div style={{fontSize:17,fontWeight:700,color:"#2A1538",marginBottom:14}}>Confirmação de atendimento</div>
        <div style={{fontSize:13,color:"#5C4A2A",marginBottom:14}}><b>Paciente:</b> {entradas[0]?.nomePaciente}</div>

        <div style={{fontSize:11,fontWeight:700,color:GOLD_DARK,textTransform:"uppercase",marginBottom:8}}>Itens a confirmar</div>
        {entradas.map((entrada,i)=>{
          const nomesForma = {dinheiro:"Dinheiro",pix:"PIX",debito:"Cartão de débito",credito:"Cartão de crédito",boleto:"Boleto"};
          const ehPagamento = entrada.tipo==="pagamento";
          const ehFalta = entrada.tipo==="falta";
          return (
            <div key={entrada._key||i} style={{marginBottom:10,padding:"10px 12px",borderRadius:4,background: ehPagamento?"#F4FAF5":ehFalta?"#FDEAEA":GOLD_PALE,border:"1px solid "+(ehPagamento?"#2E7D32":ehFalta?"#C62828":BORDER)}}>
              <div style={{fontSize:10,color:"#9A8060",marginBottom:3}}>{dataFmt(entrada.data)}</div>
              {ehPagamento ? (
                <div style={{fontSize:13,color:"#2A1538"}}>
                  <div><b>Valor:</b> {fmt(entrada.valor||0)}</div>
                  <div style={{marginTop:2}}><b>Forma:</b> {nomesForma[entrada.forma]||entrada.forma}</div>
                </div>
              ) : ehFalta ? (
                <div style={{fontSize:13,color:"#2A1538"}}>{entrada.ocorrencia==="remarcou"?"Remarcação da consulta.":"Falta na consulta."}</div>
              ) : (
                <div style={{fontSize:13,color:"#2A1538",whiteSpace:"pre-wrap"}}>{entrada.descricao}</div>
              )}
              {entrada.pagamentoPendente && (()=>{
                const pend = entrada.pagamentoPendente;
                return (
                  <div style={{marginTop:8,paddingTop:8,borderTop:"1px solid "+BORDER}}>
                    <div style={{fontSize:10,fontWeight:700,color:"#2E7D32",textTransform:"uppercase",marginBottom:4}}>Pagamento a confirmar</div>
                    <div style={{fontSize:13,color:"#2A1538"}}>
                      <div><b>Valor:</b> {fmt(pend.valor||0)}</div>
                      <div style={{marginTop:2}}><b>Forma:</b> {nomesForma[pend.forma]||pend.forma}</div>
                    </div>
                  </div>
                );
              })()}
            </div>
          );
        })}

        <div style={{fontSize:12,color:"#5C4A2A",marginTop:8,marginBottom:8}}>Confirme tudo acima com uma única assinatura:</div>
        <AssinaturaCanvas value={assinatura} onChange={setAssinatura}/>
        {erro && <div style={{fontSize:11,color:"#C62828",marginTop:8}}>{erro}</div>}
        <div onClick={enviar} style={{marginTop:16,padding:"12px",textAlign:"center",background:enviando?"#ccc":GOLD_DARK,color:"#fff",borderRadius:4,fontSize:13,fontWeight:700,cursor:enviando?"default":"pointer"}}>{enviando?"Enviando...":"Confirmar assinatura"}</div>
      </div>
    </div>
  );
}

// ── Estilos e componentes da anamnese (fora do componente de formulário) ──
// IMPORTANTE: estes componentes ficam FORA de FormularioPaciente de propósito.
// Se ficassem dentro, o React recriaria a função a cada nova tecla digitada,
// desmontando o campo e fazendo o foco (e o cursor) sumir a cada letra.
const ANAM_INPUT_STYLE = {width:"100%",padding:"20px 22px",border:"2.5px solid "+BORDER,borderRadius:12,fontSize:22,color:"#1C1410",background:"#fff",outline:"none",fontFamily:"inherit",boxSizing:"border-box",lineHeight:1.4};
const anamOptBtn = (selected) => ({
  width:"100%",padding:"20px 20px",marginBottom:12,borderRadius:12,
  border: selected?"3px solid "+PURPLE:"2.5px solid "+BORDER,
  background: selected?PURPLE:"#fff",
  color: selected?"#fff":"#2A1538",
  fontSize:19, fontWeight:selected?700:600, textAlign:"left",
  cursor:"pointer", boxSizing:"border-box", display:"flex", alignItems:"center", gap:12,
  boxShadow: selected?"0 2px 10px rgba(91,45,142,0.25)":"none",
  lineHeight:1.3,
});
const anamCheckMark = (selected) => (
  <span style={{width:26,height:26,borderRadius:6,flexShrink:0,border:selected?"2px solid #fff":"2px solid "+BORDER,background:selected?"rgba(255,255,255,0.15)":"#fff",display:"flex",alignItems:"center",justifyContent:"center",fontSize:15}}>
    {selected?"✓":""}
  </span>
);
function OpcoesUnicas({field, opcoes, an, setA}) {
  return (
    <div>
      {opcoes.map(op=>(
        <div key={op} onClick={()=>setA(field,op)} style={anamOptBtn(an[field]===op)}>
          {anamCheckMark(an[field]===op)}
          <span>{op}</span>
        </div>
      ))}
    </div>
  );
}
function OpcoesMultiplas({field, opcoes, an, toggleMulti}) {
  return (
    <div>
      {opcoes.map(op=>(
        <div key={op} onClick={()=>toggleMulti(field,op)} style={anamOptBtn(an[field].includes(op))}>
          {anamCheckMark(an[field].includes(op))}
          <span>{op}</span>
        </div>
      ))}
    </div>
  );
}
function CampoTexto({value, onChange, placeholder, area}) {
  return area ? (
    <textarea spellCheck="true" lang="pt-BR" autoCorrect="on" autoCapitalize="sentences" style={{...ANAM_INPUT_STYLE,minHeight:110,resize:"vertical",marginTop:6}} value={value} onChange={e=>onChange(e.target.value)} placeholder={placeholder}/>
  ) : (
    <input spellCheck="true" lang="pt-BR" autoCorrect="on" autoCapitalize="sentences" style={{...ANAM_INPUT_STYLE,marginTop:6}} value={value} onChange={e=>onChange(e.target.value)} placeholder={placeholder}/>
  );
}

function FormularioPaciente({formId, especialidade}) {
  const isOrtho = especialidade === "ortho";
  const [nome, setNome] = React.useState("");
  const [cpf, setCpf] = React.useState("");
  const [telefone, setTelefone] = React.useState("");
  const [email, setEmail] = React.useState("");
  const [dataNasc, setDataNasc] = React.useState("");
  const [dataNascTexto, setDataNascTexto] = React.useState("");
  const [respNome, setRespNome] = React.useState("");
  const [respCpf, setRespCpf] = React.useState("");
  const [assinatura, setAssinatura] = React.useState("");
  const [enviado, setEnviado] = React.useState(false);
  const [enviando, setEnviando] = React.useState(false);
  const [erro, setErro] = React.useState("");
  const [idade, setIdade] = React.useState(null);
  const [isMinor, setIsMinor] = React.useState(false);
  const [usarCalendario, setUsarCalendario] = React.useState(false);
  const [stepIdx, setStepIdx] = React.useState(0);

  // Anamnese — Fase 1 (universal) + módulo Ortodontia/DTM
  const [an, setAn] = React.useState({
    genero:"",
    profissao:"",
    queixa:[], queixaOutro:"",
    alergia:"", alergiaQual:"",
    medicamento:"", medicamentoQual:"",
    condicoes:[], condicoesDetalhe:"",
    denteAusente:"", denteAusenteQuais:"",
    gravida:"",
    comoConheceu:"", comoConheceuOutro:"",
    relatoLivre:"",
    bruxismo:"",
    sintomasDtm:[], sintomasDtmOutro:"",
    aparelhoAnterior:"", aparelhoTempo:"",
  });
  const setA = (k,v) => setAn(p=>({...p,[k]:v}));
  const toggleMulti = (k,val) => setAn(p=>{
    const arr = p[k].includes(val) ? p[k].filter(x=>x!==val) : [...p[k], val];
    return {...p,[k]:arr};
  });
  // Condições de saúde / Sintomas de DTM: a opção "Nenhuma" é excludente com as demais
  const toggleExcludente = (k,val,noneLabel) => setAn(p=>{
    const atual = p[k];
    if(val===noneLabel) {
      return {...p,[k]: atual.includes(noneLabel) ? [] : [noneLabel]};
    }
    const semNenhuma = atual.filter(x=>x!==noneLabel);
    const arr = semNenhuma.includes(val) ? semNenhuma.filter(x=>x!==val) : [...semNenhuma, val];
    return {...p,[k]:arr};
  });
  const toggleCondicao = (k,val) => toggleExcludente(k,val,"Nenhuma dessas");
  const toggleSintomasDtm = (k,val) => toggleExcludente(k,val,"Nenhum desses");

  const isPessoal = especialidade === "pessoal";
  const stepOrder = React.useMemo(()=>{
    if(isPessoal) return ["cadastro","profissao","genero","assinatura"];
    const base = ["cadastro","profissao","genero","queixa","alergia","medicamento","condicoes","denteAusente"];
    const gravidaStep = an.genero==="Masculino" ? [] : ["gravida"]; // não exibir se paciente informou gênero masculino
    const meio = ["comoConheceu","relato"];
    const ortho = isOrtho ? ["bruxismo","sintomasDtm","aparelhoAnterior"] : [];
    return [...base, ...gravidaStep, ...meio, ...ortho, "assinatura"];
  },[isOrtho, isPessoal, an.genero]);
  const stepKey = stepOrder[stepIdx];
  const totalSteps = stepOrder.length;

  // Máscara DD/MM/AAAA para data
  const maskData = (v) => {
    const nums = v.replace(/\D/g,"").slice(0,8);
    if(nums.length<=2) return nums;
    if(nums.length<=4) return nums.slice(0,2)+"/"+nums.slice(2);
    return nums.slice(0,2)+"/"+nums.slice(2,4)+"/"+nums.slice(4);
  };

  const onDataTexto = (v) => {
    const masked = maskData(v);
    setDataNascTexto(masked);
    const parts = masked.split("/");
    if(parts.length===3 && parts[2].length===4) {
      const d=parseInt(parts[0]), m=parseInt(parts[1]), y=parseInt(parts[2]);
      if(d>=1&&d<=31&&m>=1&&m<=12&&y>=1900&&y<=2030) {
        setDataNasc(y+"-"+(m<10?"0"+m:m)+"-"+(d<10?"0"+d:d));
      }
    }
  };

  const onDataCalendario = (v) => {
    setDataNasc(v);
    if(v) {
      const p = v.split("-");
      if(p.length===3) setDataNascTexto(p[2]+"/"+p[1]+"/"+p[0]);
    }
  };

  React.useEffect(()=>{
    if(!dataNasc) { setIdade(null); setIsMinor(false); return; }
    const nasc = new Date(dataNasc), hoje = new Date();
    let anos = hoje.getFullYear()-nasc.getFullYear();
    const m = hoje.getMonth()-nasc.getMonth();
    if(m<0||(m===0&&hoje.getDate()<nasc.getDate())) anos--;
    if(anos>=0&&anos<130) { setIdade(anos); setIsMinor(anos<18); }
  },[dataNasc]);

  const validarStep = () => {
    switch(stepKey){
      case "cadastro":
        if(!nome.trim()) return "Preencha seu nome completo";
        if(!cpf.trim()) return "Preencha seu CPF";
        if(!telefone.trim()) return "Preencha seu telefone";
        if(!email.trim()) return "Preencha seu e-mail";
        if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return "Digite um e-mail válido";
        if(!dataNasc) return "Preencha sua data de nascimento";
        if(isMinor && !respNome.trim()) return "Preencha o nome do responsável legal";
        return "";
      case "genero":
        if(!an.genero) return "Toque em uma opção para continuar";
        return "";
      case "queixa":
        if(!an.queixa.length) return "Toque em ao menos uma opção para continuar";
        if(an.queixa.includes("Outro") && !an.queixaOutro.trim()) return "Conte qual é sua queixa";
        return "";
      case "alergia":
        if(!an.alergia) return "Toque em uma opção para continuar";
        if(an.alergia==="Sim" && !an.alergiaQual.trim()) return "Informe a qual alergia";
        return "";
      case "medicamento":
        if(!an.medicamento) return "Toque em uma opção para continuar";
        if(an.medicamento==="Sim" && !an.medicamentoQual.trim()) return "Informe qual medicamento";
        return "";
      case "condicoes":
        return "";
      case "denteAusente":
        if(!an.denteAusente) return "Toque em uma opção para continuar";
        if(an.denteAusente==="Sim" && !an.denteAusenteQuais.trim()) return "Informe quais dentes";
        return "";
      case "gravida":
        if(!an.gravida) return "Toque em uma opção para continuar";
        return "";
      case "comoConheceu":
        if(!an.comoConheceu) return "Toque em uma opção para continuar";
        if(an.comoConheceu==="Outro" && !an.comoConheceuOutro.trim()) return "Conte como conheceu a clínica";
        return "";
      case "relato":
        return "";
      case "bruxismo":
        if(!an.bruxismo) return "Toque em uma opção para continuar";
        return "";
      case "sintomasDtm":
        return "";
      case "aparelhoAnterior":
        if(!an.aparelhoAnterior) return "Toque em uma opção para continuar";
        if(an.aparelhoAnterior==="Sim" && !an.aparelhoTempo) return "Selecione o tempo de uso";
        return "";
      case "assinatura":
        if(!assinatura) return "Assine no campo de assinatura";
        return "";
      default: return "";
    }
  };

  const proximo = () => {
    const err = validarStep();
    if(err){ setErro(err); return; }
    setErro("");
    if(stepIdx < totalSteps-1) { setStepIdx(stepIdx+1); window.scrollTo(0,0); }
  };
  const voltar = () => {
    setErro("");
    if(stepIdx>0) { setStepIdx(stepIdx-1); window.scrollTo(0,0); }
  };

  const enviar = async () => {
    const err = validarStep();
    if(err){ setErro(err); return; }
    setErro("");
    setEnviando(true);
    const registro = {
      nome: formatarNomeProprio(nome.trim()),
      cpf: cpf.trim(),
      telefone: telefone.replace(/\D/g,""),
      email: email.trim(),
      dataNasc,
      idade: idade+" anos",
      isMinor,
      respNome: isMinor?formatarNomeProprio(respNome.trim()):"",
      respCpf: isMinor?respCpf.trim():"",
      assinatura,
      especialidade: especialidade||"geral",
      anamnese: an,
      dataEnvio: new Date().toISOString(),
      formId,
      status: "pendente",
    };
    try {
      await aguardarFirebase(15000);
      await Promise.race([
        gravarFormularioSemSobrescrever(formId, registro),
        new Promise((_,rej)=>setTimeout(()=>rej(new Error("tempo_esgotado")),20000)),
      ]);
      setEnviado(true);
    } catch(e) {
      setEnviando(false);
      if(_fbAuthErro) setErro("Este navegador bloqueou a conexão necessária para enviar. Abra este mesmo link no Chrome ou no Safari e toque em Enviar de novo.");
      else if(e && e.message==="tempo_esgotado") setErro("Não conseguimos enviar agora. Confira sua internet e toque em Enviar de novo. Se continuar, abra este link no Chrome ou no Safari.");
      else setErro("Erro ao enviar: "+((e&&e.message)||"tente novamente"));
    }
  };

  // Estilos responsivos e grandes (idosos frequentes na clínica)
  const inpF = {width:"100%",padding:"20px 22px",border:"2.5px solid "+BORDER,borderRadius:12,fontSize:22,color:"#1C1410",background:"#fff",outline:"none",fontFamily:"inherit",boxSizing:"border-box",lineHeight:1.4};
  const lblF = {fontSize:16,letterSpacing:1,textTransform:"uppercase",color:GOLD_DARK,fontWeight:700,display:"block",marginBottom:10};
  const pergunta = {fontSize:23,fontWeight:700,color:"#2A1538",lineHeight:1.35,marginBottom:22};

  let stepContent = null;

  if(stepKey==="cadastro") {
    stepContent = (
      <div>
        <div style={pergunta}>Vamos começar com seus dados</div>
        <div style={{display:"flex",flexDirection:"column",gap:18}}>
          <div>
            <label style={lblF}>Nome completo *</label>
            <input style={inpF} value={nome} onChange={e=>setNome(e.target.value)} onBlur={()=>setNome(formatarNomeProprio(nome))} placeholder="Seu nome completo" name="name" autoComplete="name" autoCapitalize="words" spellCheck={false}/>
          </div>
          <div>
            <label style={lblF}>CPF *</label>
            <input style={inpF} value={cpf} onChange={e=>setCpf(formatCpf(e.target.value))} placeholder="000.000.000-00" name="cpf" inputMode="numeric" autoComplete="off"/>
          </div>
          <div>
            <label style={lblF}>Telefone / WhatsApp *</label>
            <input style={inpF} value={maskTelefone(telefone)} onChange={e=>setTelefone(e.target.value.replace(/\D/g,""))} placeholder="(48) 99999-9999" name="tel" inputMode="tel" autoComplete="tel"/>
          </div>
          <div>
            <label style={lblF}>E-mail *</label>
            <input style={inpF} type="email" value={email} onChange={e=>setEmail(e.target.value)} placeholder="seuemail@exemplo.com" name="email" inputMode="email" autoComplete="email" spellCheck={false}/>
          </div>
          <div>
            <label style={lblF}>Data de nascimento *</label>
            <input style={inpF} value={dataNascTexto} onChange={e=>onDataTexto(e.target.value)} placeholder="DD/MM/AAAA" inputMode="numeric" autoComplete="bday"/>
            <div onClick={()=>setUsarCalendario(!usarCalendario)} style={{fontSize:14,color:GOLD_DARK,cursor:"pointer",marginTop:8,textDecoration:"underline"}}>
              {usarCalendario?"Digitar data":"Usar calendário"}
            </div>
            {usarCalendario&&(
              <input style={{...inpF,marginTop:8}} type="date" value={dataNasc} onChange={e=>onDataCalendario(e.target.value)}/>
            )}
          </div>
          {idade!==null&&(
            <div style={{fontSize:16,color:isMinor?PURPLE:GOLD_DARK,fontWeight:600,padding:"12px 16px",background:isMinor?"rgba(91,45,142,0.06)":GOLD_PALE,borderRadius:6,border:"1.5px solid "+(isMinor?"rgba(91,45,142,0.2)":GOLD_LIGHT)}}>
              {isMinor?"⚠️ Menor de idade — preencha o responsável abaixo":idade+" anos"}
            </div>
          )}
          {isMinor&&(
            <div style={{padding:"18px 18px",background:"rgba(91,45,142,0.05)",border:"1.5px solid rgba(91,45,142,0.2)",borderRadius:8}}>
              <div style={{fontSize:13,letterSpacing:1.5,textTransform:"uppercase",color:PURPLE,fontWeight:700,marginBottom:14}}>Responsável Legal</div>
              <div style={{display:"flex",flexDirection:"column",gap:14}}>
                <div>
                  <label style={{fontSize:13,color:PURPLE,fontWeight:600,display:"block",marginBottom:6}}>Nome do responsável *</label>
                  <input style={inpF} value={respNome} onChange={e=>setRespNome(e.target.value)} onBlur={()=>setRespNome(formatarNomeProprio(respNome))} placeholder="Nome completo do responsável" name="parent-name" autoComplete="name" autoCapitalize="words" spellCheck={false}/>
                </div>
                <div>
                  <label style={{fontSize:13,color:PURPLE,fontWeight:600,display:"block",marginBottom:6}}>CPF do responsável</label>
                  <input style={inpF} value={respCpf} onChange={e=>setRespCpf(formatCpf(e.target.value))} placeholder="000.000.000-00" inputMode="numeric" autoComplete="off"/>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  } else if(stepKey==="profissao") {
    stepContent = (
      <div>
        <div style={pergunta}>Qual sua profissão ou ocupação?</div>
        <div style={{fontSize:14,color:"#9A8060",marginBottom:16,marginTop:-12}}>Ex: professora, estudante, aposentado...</div>
        <CampoTexto value={an.profissao} onChange={v=>setA("profissao",v)} placeholder="Sua profissão ou ocupação"/>
      </div>
    );
  } else if(stepKey==="genero") {
    stepContent = (
      <div>
        <div style={pergunta}>Qual seu gênero?</div>
        <OpcoesUnicas an={an} setA={setA} field="genero" opcoes={["Feminino","Masculino","Prefiro não informar"]}/>
      </div>
    );
  } else if(stepKey==="queixa") {
    stepContent = (
      <div>
        <div style={pergunta}>Qual é sua principal queixa?</div>
        <div style={{fontSize:14,color:"#9A8060",marginBottom:16,marginTop:-12}}>Pode marcar mais de uma opção</div>
        <OpcoesMultiplas an={an} toggleMulti={toggleMulti} field="queixa" opcoes={["Dor","Estética","Limpeza / Prevenção","Função mastigatória","Outro"]}/>
        {an.queixa.includes("Outro")&&<CampoTexto value={an.queixaOutro} onChange={v=>setA("queixaOutro",v)} placeholder="Descreva sua queixa"/>}
      </div>
    );
  } else if(stepKey==="alergia") {
    stepContent = (
      <div>
        <div style={pergunta}>Tem alergia a algum medicamento ou material?</div>
        <OpcoesUnicas an={an} setA={setA} field="alergia" opcoes={["Não","Sim"]}/>
        {an.alergia==="Sim"&&<CampoTexto value={an.alergiaQual} onChange={v=>setA("alergiaQual",v)} placeholder="A qual medicamento ou material?"/>}
      </div>
    );
  } else if(stepKey==="medicamento") {
    stepContent = (
      <div>
        <div style={pergunta}>Está tomando algum medicamento atualmente?</div>
        <OpcoesUnicas an={an} setA={setA} field="medicamento" opcoes={["Não","Sim"]}/>
        {an.medicamento==="Sim"&&<CampoTexto value={an.medicamentoQual} onChange={v=>setA("medicamentoQual",v)} placeholder="Qual medicamento?"/>}
      </div>
    );
  } else if(stepKey==="condicoes") {
    stepContent = (
      <div>
        <div style={pergunta}>Você tem alguma dessas condições de saúde?</div>
        <div style={{fontSize:14,color:"#9A8060",marginBottom:16,marginTop:-12}}>Pode marcar mais de uma, se for o caso</div>
        <OpcoesMultiplas an={an} toggleMulti={toggleCondicao} field="condicoes" opcoes={["Hipertensão","Diabetes","Cardiopatia","Hepatite","Nenhuma dessas"]}/>
        <label style={{...lblF,marginTop:8}}>Detalhes (opcional)</label>
        <CampoTexto value={an.condicoesDetalhe} onChange={v=>setA("condicoesDetalhe",v)} placeholder="Alguma observação sobre sua saúde"/>
      </div>
    );
  } else if(stepKey==="denteAusente") {
    stepContent = (
      <div>
        <div style={pergunta}>Você tem algum dente ausente? (sem contar os sisos)</div>
        <OpcoesUnicas an={an} setA={setA} field="denteAusente" opcoes={["Não","Sim","Não sei"]}/>
        {an.denteAusente==="Sim"&&<CampoTexto value={an.denteAusenteQuais} onChange={v=>setA("denteAusenteQuais",v)} placeholder="Quais dentes, se souber"/>}
      </div>
    );
  } else if(stepKey==="gravida") {
    stepContent = (
      <div>
        <div style={pergunta}>Está grávida?</div>
        <div style={{fontSize:14,color:"#9A8060",marginBottom:16,marginTop:-12}}>Se não for aplicável, toque em "Não"</div>
        <OpcoesUnicas an={an} setA={setA} field="gravida" opcoes={["Não","Sim"]}/>
      </div>
    );
  } else if(stepKey==="comoConheceu") {
    stepContent = (
      <div>
        <div style={pergunta}>Como você conheceu a Íntegra Clínica?</div>
        <OpcoesUnicas an={an} setA={setA} field="comoConheceu" opcoes={["Indicação","Instagram","Google","Convênio","Já sou paciente","Outro"]}/>
        {an.comoConheceu==="Outro"&&<CampoTexto value={an.comoConheceuOutro} onChange={v=>setA("comoConheceuOutro",v)} placeholder="Como você conheceu?"/>}
      </div>
    );
  } else if(stepKey==="relato") {
    stepContent = (
      <div>
        <div style={pergunta}>Quer relatar mais alguma coisa?</div>
        <div style={{fontSize:14,color:"#9A8060",marginBottom:16,marginTop:-12}}>Campo opcional — pode deixar em branco</div>
        <CampoTexto value={an.relatoLivre} onChange={v=>setA("relatoLivre",v)} placeholder="Escreva aqui, se quiser" area/>
      </div>
    );
  } else if(stepKey==="bruxismo") {
    stepContent = (
      <div>
        <div style={pergunta}>Você aperta ou range os dentes?</div>
        <OpcoesUnicas an={an} setA={setA} field="bruxismo" opcoes={["Não","Sim","Às vezes","Não sei"]}/>
      </div>
    );
  } else if(stepKey==="sintomasDtm") {
    stepContent = (
      <div>
        <div style={pergunta}>Sente algum desses sintomas?</div>
        <div style={{fontSize:14,color:"#9A8060",marginBottom:16,marginTop:-12}}>Pode marcar mais de um</div>
        <OpcoesMultiplas an={an} toggleMulti={toggleSintomasDtm} field="sintomasDtm" opcoes={["Dor de cabeça frequente","Estalos ou ruídos ao abrir a boca","Dificuldade para abrir a boca","Dor no ouvido","Cansaço no rosto ao mastigar","Não sei localizar, mas sinto desconforto","Nenhum desses"]}/>
        <label style={{...lblF,marginTop:8}}>Outro (opcional)</label>
        <CampoTexto value={an.sintomasDtmOutro} onChange={v=>setA("sintomasDtmOutro",v)} placeholder="Algum outro sintoma"/>
      </div>
    );
  } else if(stepKey==="aparelhoAnterior") {
    stepContent = (
      <div>
        <div style={pergunta}>Você já usou aparelho ortodôntico?</div>
        <OpcoesUnicas an={an} setA={setA} field="aparelhoAnterior" opcoes={["Nunca","Sim"]}/>
        {an.aparelhoAnterior==="Sim"&&(
          <div style={{marginTop:10}}>
            <label style={lblF}>Há quanto tempo?</label>
            <OpcoesUnicas an={an} setA={setA} field="aparelhoTempo" opcoes={["Menos de 1 ano","1 a 2 anos","2 a 3 anos","Mais de 3 anos","Não lembro"]}/>
          </div>
        )}
      </div>
    );
  } else if(stepKey==="assinatura") {
    stepContent = (
      <div>
        <div style={pergunta}>Para finalizar, sua assinatura</div>
        <div style={{fontSize:14,color:"#9A8060",marginBottom:10}}>Desenhe sua assinatura com o dedo no campo abaixo</div>
        <AssinaturaCanvas value={assinatura} onChange={setAssinatura}/>
        <div style={{fontSize:13,color:"#9A8060",lineHeight:1.6,padding:"14px 16px",background:"#FAFAF8",borderRadius:6,border:"1px solid "+BORDER,marginTop:20}}>
          Ao enviar este formulário, declaro que as informações prestadas são verdadeiras e autorizo a Íntegra Clínica Odontológica a utilizar estes dados para fins de atendimento odontológico.
        </div>
      </div>
    );
  }

  if(enviado) return (
    <div style={{minHeight:"100vh",background:CREAM,display:"flex",alignItems:"center",justifyContent:"center",padding:20}}>
      <div style={{background:"#fff",borderRadius:12,padding:36,maxWidth:440,width:"100%",textAlign:"center",border:"2px solid "+GOLD,boxShadow:"0 4px 24px rgba(0,0,0,0.1)"}}>
        <div style={{fontSize:56,marginBottom:16}}>✓</div>
        <div style={{fontSize:22,fontWeight:700,color:GOLD_DARK,marginBottom:10}}>Dados enviados com sucesso!</div>
        <div style={{fontSize:16,color:"#5C4A2A",lineHeight:1.6}}>Obrigado, {nome.split(" ")[0]}. Seus dados foram recebidos pela equipe da Íntegra Clínica Odontológica. Você pode fechar esta página.</div>
        <div style={{marginTop:24,padding:"14px 18px",background:GOLD_PALE,borderRadius:6,fontSize:13,color:GOLD_DARK}}>Íntegra Clínica Odontológica · Desde 1996</div>
      </div>
    </div>
  );

  const isLastStep = stepIdx === totalSteps-1;
  const progressPct = Math.round(((stepIdx+1)/totalSteps)*100);

  return (
    <div style={{minHeight:"100vh",background:CREAM,padding:"0 0 40px"}}>
      {/* Header */}
      <div style={{background:"linear-gradient(135deg,#3D1F4E 0%,#2A1538 100%)",padding:"16px 24px",display:"flex",alignItems:"center",justifyContent:"space-between",gap:12}}>
        <LogoIntegra cor="dourado" altura="clamp(52px,13vw,72px)"/>
        <DesdeManuscrito tamanho="clamp(18px,4vw,24px)"/>
      </div>

      {/* Barra de progresso */}
      <div style={{padding:"14px 20px 0",maxWidth:540,margin:"0 auto",boxSizing:"border-box"}}>
        <div style={{fontSize:13,color:GOLD_DARK,fontWeight:700,marginBottom:6}}>Etapa {stepIdx+1} de {totalSteps}</div>
        <div style={{width:"100%",height:8,background:"#EFE6D2",borderRadius:4,overflow:"hidden"}}>
          <div style={{width:progressPct+"%",height:"100%",background:GOLD,borderRadius:4,transition:"width 0.25s ease"}}/>
        </div>
      </div>

      <div style={{maxWidth:540,margin:"0 auto",padding:"20px 12px"}}>
        <div style={{background:"#fff",border:"2px solid "+BORDER,borderRadius:12,padding:"28px 18px",boxShadow:"0 2px 16px rgba(0,0,0,0.06)"}}>
          {stepContent}

          {erro&&<div style={{fontSize:15,color:"#C62828",padding:"12px 16px",background:"#FFF0F0",border:"1.5px solid #E57373",borderRadius:6,marginTop:18}}>{erro}</div>}

          <div style={{display:"flex",gap:10,marginTop:26}}>
            {stepIdx>0&&(
              <div onClick={voltar} style={{padding:"18px 20px",background:"#fff",border:"2px solid "+BORDER,color:"#5C4A2A",borderRadius:10,cursor:"pointer",fontSize:18,fontWeight:700,textAlign:"center"}}>
                ← Voltar
              </div>
            )}
            {!isLastStep&&(
              <div onClick={proximo} style={{flex:1,padding:"18px",background:GOLD_DARK,color:"#fff",borderRadius:10,cursor:"pointer",fontSize:18,fontWeight:700,textAlign:"center",letterSpacing:0.5}}>
                Próximo →
              </div>
            )}
            {isLastStep&&(
              <div onClick={enviando?null:enviar} style={{flex:1,padding:"18px",background:enviando?"#ccc":GOLD_DARK,color:"#fff",borderRadius:10,cursor:enviando?"default":"pointer",fontSize:18,fontWeight:700,textAlign:"center",letterSpacing:0.5}}>
                {enviando?"Enviando...":"Enviar dados"}
              </div>
            )}
          </div>
        </div>

        <div style={{textAlign:"center",marginTop:20,fontSize:12,color:"#9A8060"}}>
          Íntegra Clínica Odontológica · www.odontologiaintegra.com.br
        </div>
      </div>
    </div>
  );
}

// ─── LISTA DE FORMULÁRIOS RECEBIDOS ─────────────────
function FormulariosRecebidos({onImportar}) {
  const [formularios, setFormularios] = React.useState(null);
  const [erro, setErro] = React.useState(null);
  const [ordenacao, setOrdenacao] = React.useState("recentes"); // "recentes" | "nome"
  const [filtro, setFiltro] = React.useState("");

  React.useEffect(()=>{
    let consulta = null;
    const cb = (snap)=>{
      const data = snap.val();
      if(!data) { setFormularios([]); return; }
      const list = Object.entries(data).map(([k,v])=>({...v,_key:k}));
      setFormularios(list);
    };
    onFirebaseReady(()=>{
      consulta = _fbDb.ref("formularios").orderByChild("dataEnvio");
      consulta.on("value", cb, (err)=>{
        // Antes, uma falha aqui (ex: permissão negada) deixava a tela presa em
        // "Carregando..." para sempre, sem nenhum aviso — agora mostra o erro de verdade.
        setErro(err.message);
      });
    });
    return ()=>{ if(consulta) consulta.off("value", cb); };
  },[]);

  const importar = (f) => {
    onImportar({
      nome: f.nome||"",
      cpf: f.cpf||"",
      telefone: f.telefone||"",
      email: f.email||"",
      dataNasc: f.dataNasc||"",
      idade: f.idade||"",
      isMinor: f.isMinor||false,
      respNome: f.respNome||"",
      respCpf: f.respCpf||"",
      assinatura: f.assinatura||"",
      anamnese: f.anamnese||null,
      anamneseEspecialidade: f.especialidade||"",
    });
    _fbDb.ref("formularios/"+f._key+"/status").set("importado");
    showToast("Formulário de "+f.nome+" aberto — dados carregados na aba Paciente");
    window.scrollTo({top:0,behavior:"smooth"});
  };

  const excluir = (f) => {
    if(!window.confirm("Excluir formulário de "+f.nome+"?")) return;
    _fbDb.ref("formularios/"+f._key).remove();
  };

  const fmtData = (iso) => { if(!iso) return ""; const d=new Date(iso); return d.toLocaleDateString("pt-BR")+" "+d.toLocaleTimeString("pt-BR",{hour:"2-digit",minute:"2-digit"}); };

  if(erro) return <div style={{fontSize:11,color:"#C62828",padding:12,textAlign:"center"}}>Erro ao carregar: {erro}</div>;
  if(!formularios) return <div style={{fontSize:11,color:"#9A8060",padding:12}}>Carregando formulários...</div>;
  if(!formularios.length) return <div style={{fontSize:11,color:"#9A8060",padding:12,textAlign:"center"}}>Nenhum formulário recebido ainda.</div>;

  const formulariosOrdenados = [...formularios]
    .filter(f => !filtro || semAcento(f.nome||"").includes(semAcento(filtro)))
    .sort((a,b) => ordenacao==="nome"
    ? (a.nome||"").localeCompare(b.nome||"","pt-BR")
    : (b.dataEnvio||"").localeCompare(a.dataEnvio||""));

  return (
    <div>
      <input value={filtro} onChange={e=>setFiltro(e.target.value)} placeholder="Buscar por nome..." style={{width:"100%",padding:"9px 12px",border:"1px solid "+BORDER,borderRadius:5,fontSize:13,outline:"none",marginBottom:8,boxSizing:"border-box"}}/>
      <div style={{display:"flex",gap:6,marginBottom:8}}>
        <div onClick={()=>setOrdenacao("recentes")} style={{padding:"4px 12px",borderRadius:20,fontSize:10,fontWeight:700,cursor:"pointer",border:"1px solid "+(ordenacao==="recentes"?GOLD_DARK:BORDER),background:ordenacao==="recentes"?GOLD_DARK:"#fff",color:ordenacao==="recentes"?"#fff":"#9A8060"}}>Mais recentes</div>
        <div onClick={()=>setOrdenacao("nome")} style={{padding:"4px 12px",borderRadius:20,fontSize:10,fontWeight:700,cursor:"pointer",border:"1px solid "+(ordenacao==="nome"?GOLD_DARK:BORDER),background:ordenacao==="nome"?GOLD_DARK:"#fff",color:ordenacao==="nome"?"#fff":"#9A8060"}}>Nome (A-Z)</div>
      </div>
      {formulariosOrdenados.length===0 && <div style={{fontSize:11,color:"#9A8060",textAlign:"center",padding:12}}>Nenhum formulário encontrado.</div>}
      <div style={{display:"flex",flexDirection:"column",gap:6,maxHeight:560,overflowY:"auto",paddingRight:4}}>
      {formulariosOrdenados.map(f=>(
        <div key={f._key} style={{display:"flex",alignItems:"center",gap:10,padding:"10px 12px",border:"1px solid "+(f.status==="importado"?BORDER:GOLD),borderRadius:4,background:f.status==="importado"?"#FAFAF8":"#FFF"}}>
          <div style={{width:4,height:36,background:f.status==="importado"?"#9A8060":GOLD,borderRadius:2,flexShrink:0}}/>
          <div style={{flex:1,minWidth:0}}>
            <div style={{fontSize:12,fontWeight:600,color:"#1C1410"}}>{f.nome}</div>
            <div style={{fontSize:10,color:"#9A8060"}}>{f.cpf} · {fmtData(f.dataEnvio)}</div>
          </div>
          <div style={{display:"flex",gap:6,flexShrink:0}}>
            {f.status!=="importado"&&<div onClick={()=>importar(f)} style={{padding:"5px 10px",background:GOLD,color:"#fff",borderRadius:3,cursor:"pointer",fontSize:10,fontWeight:600}}>Importar</div>}
            {f.status==="importado"&&<div onClick={()=>importar(f)} style={{padding:"5px 10px",background:"#E8F5E9",border:"1px solid #4CAF50",color:"#2E7D32",borderRadius:3,cursor:"pointer",fontSize:10,fontWeight:600}}>📂 Abrir</div>}
            {f.status==="importado"&&<span style={{fontSize:9,color:"#9A8060"}}>✓</span>}
            <div onClick={()=>excluir(f)} style={{padding:"5px 8px",border:"1px solid #E57373",borderRadius:3,cursor:"pointer",fontSize:10,color:"#C62828"}}>🗑</div>
          </div>
        </div>
      ))}
      </div>
    </div>
  );
}

// ─── CORRETOR ORTOGRÁFICO GLOBAL ─────────────────
// Em vez de ligar spellcheck campo por campo (frágil — sempre falta algum
// quando um campo novo é criado), este hook varre o sistema inteiro uma vez
// e passa a observar o DOM: qualquer <input> ou <textarea> que apareça depois
// (novo achado, novo procedimento, etc.) recebe o corretor automaticamente.
// Campos que já têm spellCheck={false} de propósito (nome, CPF, telefone,
// campos de código) são respeitados e ficam de fora.
function useCorretorOrtografico() {
  React.useEffect(()=>{
    const TIPOS_SEM_CORRETOR = new Set(["tel","number","email","password","date","checkbox","radio","file","hidden","range","color","month","week","time"]);
    const aplicar = (el) => {
      if(!el || !el.tagName) return;
      const tag = el.tagName.toLowerCase();
      if(tag!=="textarea" && tag!=="input") return;
      if(tag==="input" && TIPOS_SEM_CORRETOR.has((el.type||"text").toLowerCase())) return;
      if(el.getAttribute("spellcheck")==="false") return;
      if(el.hasAttribute("data-nospell")) return;
      el.setAttribute("spellcheck","true");
      el.setAttribute("lang","pt-BR");
      el.setAttribute("autocorrect","on");
    };
    const varrer = (root) => {
      try {
        if(root.nodeType===1 && (root.tagName==="INPUT"||root.tagName==="TEXTAREA")) aplicar(root);
        if(root.querySelectorAll) root.querySelectorAll("input,textarea").forEach(aplicar);
      } catch(e){}
    };
    varrer(document);
    const obs = new MutationObserver((mutations)=>{
      for(const m of mutations){
        if(m.addedNodes) m.addedNodes.forEach(n=>{ if(n.nodeType===1) varrer(n); });
      }
    });
    obs.observe(document.body,{childList:true,subtree:true});
    return ()=>obs.disconnect();
  },[]);
}

// ─── TOAST GLOBAL (feedback visual de ações) ─────────────────
let _toastListeners = [];
function showToast(msg, type) {
  _toastListeners.forEach(fn=>fn(msg, type||"success"));
}
function ToastContainer() {
  const [toasts, setToasts] = React.useState([]);
  React.useEffect(()=>{
    const listener = (msg, type) => {
      const id = Date.now()+"_"+Math.random();
      setToasts(prev=>[...prev, {id, msg, type}]);
      setTimeout(()=>{ setToasts(prev=>prev.filter(t=>t.id!==id)); }, 2400);
    };
    _toastListeners.push(listener);
    return ()=>{ _toastListeners = _toastListeners.filter(l=>l!==listener); };
  },[]);
  if(!toasts.length) return null;
  return (
    <div className="no-print" style={{position:"fixed",bottom:22,left:"50%",transform:"translateX(-50%)",zIndex:99999,display:"flex",flexDirection:"column",gap:8,alignItems:"center",pointerEvents:"none"}}>
      {toasts.map(t=>(
        <div key={t.id} style={{
          background: t.type==="error"?"#C62828":"#2E7D32",
          color:"#fff",padding:"10px 18px",borderRadius:24,fontSize:13,fontWeight:600,
          boxShadow:"0 4px 18px rgba(0,0,0,0.28)",display:"flex",alignItems:"center",gap:8,
          maxWidth:"88vw",textAlign:"center",
        }}>
          <span>{t.type==="error"?"⚠":"✓"}</span>
          <span>{t.msg}</span>
        </div>
      ))}
    </div>
  );
}

function App() {
  useCorretorOrtografico();
  // Detectar URL de formulário público /f/xxxxx
  const urlPath = typeof window !== "undefined" ? window.location.pathname : "";
  const formMatch = urlPath.match(/\/f\/([a-zA-Z0-9_-]+)/);
  if(formMatch) {
    const espParam = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("esp") : "";
    return <FormularioPaciente formId={formMatch[1]} especialidade={espParam||"geral"}/>;
  }
  const grupoMatch = urlPath.match(/\/v\/g\/([a-zA-Z0-9_-]+)/);
  if(grupoMatch) {
    return <AssinaturaGrupoPublica groupId={grupoMatch[1]}/>;
  }
  const visitaMatch = urlPath.match(/\/v\/([a-zA-Z0-9_-]+)/);
  if(visitaMatch) {
    return <AssinaturaVisitaPublica visitaId={visitaMatch[1]}/>;
  }

  const [pag, setPag] = useState("p1");
  const [showConfigs, setShowConfigs] = useState(false);
  const [showCalcGeral, setShowCalcGeral] = useState(false);
  const driveLogado = useDriveLogado();
  // configs loaded directly in p3 useState initializer
  const [relatorioSalvo, setRelatorioSalvo] = useState(false);
  const [previewAberto, setPreviewAberto] = useState(false);
  const [p1, setP1, desfazerP1, podeDesfazerP1] = useUndo(p1Initial);
  // p2: useState normal para evitar perda de foco no obsTexto
  // desfazer manual com histórico separado
  const [p2, _setP2Raw] = useState({...p2Initial, achados: getAchadosInicial()});
  const [p2Hist, setP2Hist] = useState([{...p2Initial, achados: getAchadosInicial()}]);
  const [p2HIdx, setP2HIdx] = useState(0);
  const setP2 = (val) => {
    const novo = typeof val === "function" ? val(p2) : val;
    _setP2Raw(novo);
    // Só registra no histórico para ações clínicas (não para texto digitado)
    const isTextoDigitado = typeof val !== "function" &&
      val !== null && typeof val === "object" &&
      Object.keys(val).length <= 2 &&
      (val.obsTexto !== undefined || val.obsCorrigido !== undefined || val.obsAchados !== undefined || val.notasInternas !== undefined);
    if(!isTextoDigitado) {
      setP2Hist(h => { const nh=[...h.slice(0,p2HIdx+1),novo]; setP2HIdx(nh.length-1); return nh.slice(-20); });
    }
  };
  const desfazerP2 = () => {
    if(p2HIdx>0){ const ni=p2HIdx-1; setP2HIdx(ni); _setP2Raw(p2Hist[ni]); }
  };
  const podeDesfazerP2 = p2HIdx > 0;
  const [p3, setP3] = useState(()=>{
    const cfg = loadConfigs();
    return {
      ...p3Initial,
      ds: cfg.descontoPadrao||0,
      ci: cfg.parcelasIsentas||"0",
      quemPaga: cfg.quemPaga||"comprador",
      plano: cfg.plano||"hora",
    };
  });
  const [p3History, setP3History] = useState([p3Initial]);
  const [p3HIdx, setP3HIdx] = useState(0);
  const sp3 = (k,v) => {
    setP3(prev => {
      const novo = {...prev,[k]:v};
      setP3History(h => { const nh=[...h.slice(0,p3HIdx+1),novo]; setP3HIdx(nh.length-1); return nh.slice(-20); });
      return novo;
    });
  };
  const desfazerP3 = () => {
    if(p3HIdx>0) { const ni=p3HIdx-1; setP3HIdx(ni); setP3(p3History[ni]); }
  };
  const podeDesfazerP3 = p3HIdx > 0;
  const [p4Total, setP4Total] = useState(0);
  const _p4Init = (() => {
    const saved = loadPersisted("integra_p4config", p4Initial);
    return {
      ...p4Initial,
      procsBase: saved.procsBase || null,
      customProcs: (()=>{const all=(saved.customProcs||[]).map(c=>({...c, _permanente:true, ativo:false}));const seen=new Set();return all.filter(c=>{const key=c.id||c.nome;if(seen.has(key))return false;seen.add(key);return true;});})(),
    };
  })();
  const [p4State, setP4State, desfazerP4, podeDesfazerP4] = useUndo(_p4Init);

  // Salvar configuração permanente dos procedimentos (não os itens do atendimento)
  useEffect(() => {
    savePersisted("integra_p4config", {
      procsBase: p4State.procsBase || null,
      customProcs: (()=>{const all=(p4State.customProcs||[]).map(c=>({...c, _permanente:true}));const seen=new Set();return all.filter(c=>{const key=c.id;if(seen.has(key))return false;seen.add(key);return true;});})(),
    });
  }, [p4State.procsBase, p4State.customProcs]);

  // Salvar achados editáveis permanentes
  useEffect(() => {
    if(p2.achados) {
      savePersisted("integra_achados_config", p2.achados);
    }
  }, [p2.achados]);

  const previewProps = {p1, p2, p3, p4State};

  // Firebase Realtime Sync
  const fb = useFirebaseSync("", p1, p2, p3, p4State, setP1, _setP2Raw, setP3, setP4State);
  const [showFbModal, setShowFbModal] = useState(false);
  const [showWelcome, setShowWelcome] = useState(true);
  const [showGlobalPasta, setShowGlobalPasta] = useState(false);
  const [modalSalvar, setModalSalvar] = useState(null); // {msg, onSobrepor, onDuplicar, onCancelar}
  const [conflitoArq, setConflitoArq] = useState(null); // {nome, nomeDentro, cpfDentro, donoTemOutro, onResolver, onCancelar}

  const salvarNoDriveAgora = async (dadosP1, dadosP2, dadosP3, dadosP4) => {
    if(!_gdriveToken) return;
    try {
      const rel = {id:Date.now()+Math.floor(Math.random()*1000), data:new Date().toISOString(), paciente:dadosP1.nome||"Sem nome", cpf:dadosP1.cpf||"", telefone:dadosP1.telefone||"", dataNasc:dadosP1.dataNasc||"", responsavel:dadosP1.responsavel||"", dataConsulta:dadosP1.dataConsulta||"", valorTotal:parseFloat(dadosP3.vb)||0, _p1:dadosP1, _p2:dadosP2, _p3:dadosP3, _p4:dadosP4};
      const alvo = driveArquivoDoPaciente(dadosP1);
      const res = await gdriveSalvarAtendimento(rel,false,alvo);
      if(res && res.precisaConfirmar) {
        setModalSalvar({
          msg: "Já existe um arquivo para "+(dadosP1.nome||"este paciente")+" no Google Drive.",
          onSobrepor: async()=>{ setModalSalvar(null); try{ const r2 = await gdriveSalvarAtendimento(rel,true); if(r2&&r2.id) { driveVincular({id:r2.id,name:r2.name}, dadosP1, false); _lastSyncHash=""; } showToast("Salvo na nuvem"); notifyDriveDataChanged(); }catch(e2){ showToast("Erro ao salvar: "+e2.message,"error"); } },
          onDuplicar: async()=>{ setModalSalvar(null); try{ const r2 = await gdriveSalvarAtendimento(rel,"novo"); if(r2&&r2.id) { driveVincular({id:r2.id,name:r2.name}, dadosP1, true); _lastSyncHash=""; } showToast("Salvo na nuvem como novo arquivo"); notifyDriveDataChanged(); }catch(e2){ showToast("Erro ao salvar: "+e2.message,"error"); } },
          onCancelar: ()=>setModalSalvar(null),
        });
      } else {
        if(res && res.id) driveVincular({id:res.id,name:res.name}, dadosP1, !!res.criado);
        showToast("Salvo na nuvem");
        notifyDriveDataChanged();
      }
    } catch(e) { showToast("Erro ao salvar: "+e.message,"error"); }
  };
  const [modelos, setModelos] = useState([]); // modelos de procedimentos salvos
  const [equipeGlobal, setEquipeGlobal] = useState(EQUIPE);

  // Equipe clínica: mesmo padrão dos modelos — cache local instantâneo + sincronização
  // em tempo real via Firebase, para editar uma vez e refletir em todos os computadores.
  useEffect(() => {
    try { const local = JSON.parse(localStorage.getItem("integra_equipe")||"[]"); if(local.length) setEquipeGlobal(local); } catch(e){}
    onFirebaseReady(()=>{
      _fbDb.ref(EQUIPE_FB_PATH).on("value",(snap)=>{
        const data = snap.val();
        const lista = !data ? EQUIPE : (Array.isArray(data) ? data : Object.values(data));
        setEquipeGlobal(lista);
        try{localStorage.setItem("integra_equipe",JSON.stringify(lista));}catch(e){}
      });
    });
    return ()=>{ if(_fbDb) _fbDb.ref(EQUIPE_FB_PATH).off(); };
  }, []);

  // Modelos de procedimentos: pintura instantânea com cache local + sincronização
  // em tempo real com o Firebase (mesmo padrão já usado nos formulários recebidos).
  // Isso resolve a lista não atualizar entre computadores diferentes.
  useEffect(() => {
    try { const local = JSON.parse(localStorage.getItem("integra_modelos_v1")||"[]"); if(local.length) setModelos(local); } catch(e){}
    onFirebaseReady(()=>{
      _fbDb.ref(MODELOS_FB_PATH).on("value",(snap)=>{
        const data = snap.val();
        const lista = !data ? [] : (Array.isArray(data) ? data : Object.values(data));
        setModelos(lista);
        try{localStorage.setItem("integra_modelos_v1",JSON.stringify(lista));}catch(e){}
      });
    });
    return ()=>{ if(_fbDb) _fbDb.ref(MODELOS_FB_PATH).off(); };
  }, []);

  // Altura real da barra de ações fixa (muda com a largura da tela: no celular ela quebra em mais linhas).
  const barraRef = React.useRef(null);
  const [alturaBarra, setAlturaBarra] = React.useState(52);
  React.useEffect(()=>{
    const el = barraRef.current;
    if(!el) return;
    const medir = ()=>setAlturaBarra(el.offsetHeight||52);
    medir();
    let ro = null;
    if(typeof ResizeObserver!=="undefined") { ro = new ResizeObserver(medir); ro.observe(el); }
    window.addEventListener("resize", medir);
    return ()=>{ if(ro) ro.disconnect(); window.removeEventListener("resize", medir); };
  });

  // Reconexão automática à última sessão foi desativada (ago/2026) — fazia o sistema
  // reabrir sozinho o último paciente trabalhado, mesmo dias depois, o que gerava risco
  // de edição acidental. A sincronização entre computadores continua disponível, mas
  // agora só liga quando o usuário conecta manualmente (modal de sessão).

  return (
    <div style={{paddingBottom:64,fontFamily:"'Outfit',system-ui,sans-serif",background:"#FDFAF4",minHeight:"100vh"}}>
      {/* Espaço do tamanho exato da barra fixa (medido), para ela não cobrir o início da página */}
      <div className="no-print" style={{height:alturaBarra}}/>
      {pag!=="rel"&&<Header/>}
      <ToastContainer/>
      <DriveAutoSync p1={p1} p2={p2} p3={p3} p4State={p4State} setP1={setP1} setP2={setP2} setP3={setP3} setP4State={setP4State}/>

      {/* Barra de ações globais — fixa em TODAS as abas */}
        <div ref={barraRef} className="no-print" style={{position:"fixed",top:0,left:0,right:0,zIndex:150,padding:"6px 12px",display:"flex",gap:5,alignItems:"center",justifyContent:"center",flexWrap:"wrap",background:CREAM,borderBottom:"1.5px solid "+BORDER,backdropFilter:"blur(8px)",boxShadow:"0 1px 4px rgba(0,0,0,0.06)"}}>

          {/* Pacientes em nuvem — principal */}
          {driveLogado&&(
            <div onClick={()=>setShowGlobalPasta(true)} style={{display:"flex",alignItems:"center",gap:5,padding:"7px 14px",background:GOLD_DARK,color:"#fff",borderRadius:20,cursor:"pointer",fontSize:10,fontWeight:700,boxShadow:"0 2px 6px rgba(122,96,32,0.25)"}}>
              ☁ Pacientes
            </div>
          )}

          {/* Salvar no Drive */}
          {driveLogado&&(
            <div onClick={()=>salvarNoDriveAgora(p1,p2,p3,p4State)} style={{display:"flex",alignItems:"center",gap:4,padding:"6px 12px",background:CREAM,border:"1px solid "+BORDER,color:GOLD_DARK,borderRadius:20,cursor:"pointer",fontSize:10,fontWeight:600}}>
              ☁ Salvar
            </div>
          )}

          {/* Exportar PDF */}
          <div onClick={async()=>{const prev=pag;setPag("rel");setTimeout(async()=>{try{await gerarPDFRelatorio();}catch(e){console.error(e);alert("Erro ao gerar PDF: "+e.message);}setPag(prev);},1500);}} style={{display:"flex",alignItems:"center",gap:4,padding:"6px 12px",background:CREAM,border:"1px solid "+BORDER,color:GOLD_DARK,borderRadius:20,cursor:"pointer",fontSize:10,fontWeight:600}}>
            📄 PDF
          </div>

          {/* Imprimir */}
          <div onClick={()=>{const prev=pag;setPag("rel");setTimeout(()=>window.print(),300);setTimeout(()=>setPag(prev),600);}} style={{display:"flex",alignItems:"center",gap:4,padding:"6px 12px",background:CREAM,border:"1px solid "+BORDER,color:GOLD_DARK,borderRadius:20,cursor:"pointer",fontSize:10,fontWeight:600}}>
            🖨️ Imprimir
          </div>

          {/* Firebase Sync — integrado na barra */}
          <div onClick={()=>setShowFbModal(true)} style={{display:"flex",alignItems:"center",gap:5,padding:"6px 12px",background:CREAM,border:"1px solid "+(fb.fbConectado?"#4CAF50":BORDER),color:fb.fbConectado?"#2E7D32":GOLD_DARK,borderRadius:20,cursor:"pointer",fontSize:10,fontWeight:600}}>
            <div style={{width:8,height:8,borderRadius:"50%",background:fb.fbConectado?"#4CAF50":"#ccc"}}/>
            {fb.fbConectado?("Rede "+fb.fbSessao):"📡 Rede"}
          </div>

          {/* Salvar local — discreto */}
          <div onClick={()=>{
            const dup = verificarDuplicata(p1);
            if(dup) {
              setModalSalvar({
                msg: "Já existe um atendimento salvo para este paciente.",
                onSobrepor: ()=>{ setModalSalvar(null); salvarRelatorio(p1,p2,p3,p4State,true); setRelatorioSalvo(true); setTimeout(()=>setRelatorioSalvo(false),3000); },
                onDuplicar: ()=>{ setModalSalvar(null); salvarRelatorio(p1,p2,p3,p4State,false); setRelatorioSalvo(true); setTimeout(()=>setRelatorioSalvo(false),3000); },
                onCancelar: ()=>setModalSalvar(null),
              });
            } else { salvarRelatorio(p1,p2,p3,p4State,false); setRelatorioSalvo(true); setTimeout(()=>setRelatorioSalvo(false),3000); }
          }} style={{display:"flex",alignItems:"center",gap:4,padding:"6px 10px",background:relatorioSalvo?GOLD_DARK:CREAM,border:"1px solid "+BORDER,color:relatorioSalvo?"#fff":"#9A8060",borderRadius:20,cursor:"pointer",fontSize:9,fontWeight:500}}>
            {relatorioSalvo?"✓":"💾"}
          </div>

          {/* Separador + Conta Google */}
          <div style={{width:1,height:20,background:BORDER,margin:"0 2px"}}/>
          {driveLogado?(
            <div onClick={async()=>{_gdriveFolderId=null;try{await gdriveLogin(true);}catch(e){notifyDriveLogin();}}} style={{padding:"5px 8px",cursor:"pointer",fontSize:9,color:"#9A8060",borderRadius:20,border:"1px solid "+BORDER}}>
              Trocar conta
            </div>
          ):(
            <div onClick={async()=>{try{await gdriveEnsureScript();await gdriveLogin();}catch(e){alert(e.message.includes("cancelado")||e.message.includes("access_denied")?"Use: integratrindade@gmail.com, arthurarioli@hotmail.com ou arthurfloripa.aac@gmail.com":"Erro: "+e.message);}}} style={{display:"flex",alignItems:"center",gap:4,padding:"6px 12px",background:CREAM,border:"1px solid "+BORDER,borderRadius:20,cursor:"pointer",fontSize:10,fontWeight:600,color:GOLD_DARK}}>
              <svg width="12" height="12" viewBox="0 0 48 48"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>
              Google
            </div>
          )}
        </div>
      <div className="no-print" style={{height:44}}/>

      {/* Modal Pasta Drive Global */}
      {showGlobalPasta&&<DrivePastaModal onClose={()=>setShowGlobalPasta(false)} onCarregar={(dados,arq)=>{
        aplicarPacienteSalvo(dados, arq, {p1:setP1,p2:setP2,p3:setP3,p4:setP4State}, {p3,p4:p4State});
        setShowGlobalPasta(false);
      }}/>}

      {/* Modal Firebase Sync */}
      {showFbModal&&(
        <div style={{position:"fixed",top:0,left:0,right:0,bottom:0,background:"rgba(0,0,0,0.5)",zIndex:600,display:"flex",alignItems:"center",justifyContent:"center",padding:16}} onClick={()=>setShowFbModal(false)}>
          <div onClick={e=>e.stopPropagation()} style={{background:"#fff",borderRadius:8,padding:24,maxWidth:400,width:"90%",boxShadow:"0 8px 32px rgba(0,0,0,0.3)"}}>
            <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:4}}>
              <div style={{fontSize:14,fontWeight:700,color:GOLD_DARK}}>Sincronização em Tempo Real</div>
              <div onClick={()=>setShowFbModal(false)} style={{cursor:"pointer",fontSize:18,color:"#9A8060",padding:"2px 8px",lineHeight:1}}>✕</div>
            </div>
            <div style={{fontSize:11,color:"#9A8060",marginBottom:16,lineHeight:1.5}}>
              Conecte dois computadores na mesma sessão para sincronizar dados automaticamente. Tudo que for digitado em um aparece no outro em tempo real.
            </div>
            {fb.fbConectado?(
              <div>
                <div style={{padding:16,background:"#E8F5E9",border:"1px solid #4CAF50",borderRadius:8,marginBottom:12,textAlign:"center"}}>
                  <div style={{display:"flex",alignItems:"center",justifyContent:"center",gap:12,marginBottom:8}}>
                    <div style={{width:12,height:12,borderRadius:"50%",background:"#4CAF50",boxShadow:"0 0 8px #4CAF50"}}/>
                    <div style={{width:40,height:2,background:"#4CAF50",borderRadius:1}}/>
                    <div style={{fontSize:20}}>🔗</div>
                    <div style={{width:40,height:2,background:"#4CAF50",borderRadius:1}}/>
                    <div style={{width:12,height:12,borderRadius:"50%",background:"#4CAF50",boxShadow:"0 0 8px #4CAF50"}}/>
                  </div>
                  <div style={{fontSize:13,fontWeight:700,color:"#2E7D32"}}>Conexão ativa</div>
                  <div style={{fontSize:16,fontWeight:700,color:"#1C1410",marginTop:4}}>{fb.fbSessao}</div>
                  {fb.fbUltimoSync&&<div style={{fontSize:10,color:"#9A8060",marginTop:6}}>Último sync: {fb.fbUltimoSync.toLocaleTimeString("pt-BR")}</div>}
                </div>
                <div style={{padding:"10px 14px",background:GOLD_PALE,border:"1px solid "+GOLD,borderRadius:4,marginBottom:12,fontSize:11,color:GOLD_DARK,lineHeight:1.5,textAlign:"center"}}>
                  No outro computador, conecte com: <strong>{fb.fbSessao}</strong>
                </div>
                <div onClick={()=>{fb.desconectar();setShowFbModal(false);}} style={{padding:"10px",background:"#fff",border:"1px solid #E57373",borderRadius:4,cursor:"pointer",fontSize:12,color:"#C62828",textAlign:"center",fontWeight:600}}>
                  Desconectar
                </div>
              </div>
            ):(
              <div>
                <div style={{fontSize:10,letterSpacing:2,textTransform:"uppercase",color:GOLD_DARK,fontWeight:700,marginBottom:8}}>Nome da sessão</div>
                <input value={fb.fbSessao} onChange={e=>fb.setFbSessao(e.target.value.replace(/[^a-zA-Z0-9_-]/g,""))} placeholder="ex: consultorio-1" style={{width:"100%",padding:"10px 12px",border:"1px solid "+BORDER,borderRadius:3,fontSize:14,fontWeight:600,color:GOLD_DARK,outline:"none",boxSizing:"border-box",marginBottom:8}}/>
                <div style={{fontSize:10,color:"#9A8060",marginBottom:16,lineHeight:1.5}}>
                  Use o mesmo nome nos dois computadores. Ex: <strong>consultorio-1</strong> ou o nome do paciente.
                </div>
                <div style={{display:"flex",gap:8}}>
                  <div onClick={()=>{if(!fb.fbSessao.trim()){alert("Digite um nome para a sessão");return;}onFirebaseReady(()=>fb.conectar(fb.fbSessao));setShowFbModal(false);}} style={{flex:1,padding:"11px",background:GOLD_DARK,color:"#fff",borderRadius:4,cursor:"pointer",fontSize:12,fontWeight:700,textAlign:"center"}}>
                    Conectar
                  </div>
                  <div onClick={()=>setShowFbModal(false)} style={{padding:"11px 16px",background:"#fff",border:"1px solid "+BORDER,borderRadius:4,cursor:"pointer",fontSize:12,color:"#9A8060",textAlign:"center"}}>
                    Cancelar
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      <CalculadoraFlutuante/>
      {/* Botão Preview flutuante */}
      {pag!=="rel"&&(
        <div className="no-print preview-btn" onClick={()=>setPreviewAberto(!previewAberto)} style={{
          position:"fixed",bottom:76,right:16,zIndex:200,
          background:previewAberto?"#3D1F4E":GOLD,color:"#fff",
          borderRadius:24,padding:"9px 14px",fontSize:10,fontWeight:700,
          cursor:"pointer",boxShadow:"0 3px 12px rgba(0,0,0,0.3)",
          display:"flex",alignItems:"center",gap:5,letterSpacing:1,
          textTransform:"uppercase",
        }}>
          {previewAberto?"✕ Fechar":"👁 Preview"}
        </div>
      )}

      {/* Painel de preview */}
      {previewAberto&&pag!=="rel"&&(
        <div className="no-print" style={{
          position:"fixed",top:0,right:0,width:"min(420px,90vw)",height:"100vh",
          background:"#fff",boxShadow:"-4px 0 24px rgba(0,0,0,0.15)",
          zIndex:190,overflowY:"auto",paddingBottom:80,
        }}>
          <div style={{padding:"12px 16px",background:"#3D1F4E",display:"flex",alignItems:"center",justifyContent:"space-between"}}>
            <span style={{fontSize:11,color:GOLD_LIGHT,fontWeight:700,letterSpacing:2,textTransform:"uppercase"}}>Preview do Relatório</span>
            <span onClick={()=>setPreviewAberto(false)} style={{color:"#9A8060",cursor:"pointer",fontSize:16}}>✕</span>
          </div>
          <div style={{transform:"scale(0.72)",transformOrigin:"top left",width:"139%",pointerEvents:"none"}}>
            <Relatorio {...previewProps} isPreview={true} onSetModoRel={v=>sp3("modoRel",v)}/>
          </div>
        </div>
      )}

      {pag==="p1"&&<P1 data={p1} setData={setP1} equipeGlobal={equipeGlobal} setEquipeGlobal={setEquipeGlobal} onNovoPaciente={()=>{
  setP1(p1Initial);
  _setP2Raw(p2EmBranco());
  setP3(prev=>p3EmBranco(prev));
  setP4State(prev=>p4EmBranco(prev));
  driveDesvincular();
}} onImportarFormulario={async (f)=>{
  const camposForm = {nome:f.nome, cpf:f.cpf, telefone:f.telefone, email:f.email||"", dataNasc:f.dataNasc, idade:f.idade, isMinor:f.isMinor, respNome:f.respNome, respCpf:f.respCpf, assinatura:f.assinatura||"", anamnese:f.anamnese||null, anamneseEspecialidade:f.anamneseEspecialidade||""};
  const cpfForm = (f.cpf||"").replace(/\D/g,"");
  // Paciente em branco: só o responsável clínico e a data já escolhidos na tela são mantidos.
  const p1Novo = {...p1Initial, responsavel:p1.responsavel, dataConsulta:p1.dataConsulta, ...camposForm};

  // Esse CPF já tem arquivo salvo? Se tiver (e for mesmo dele), abre com TUDO que já estava salvo.
  let existente = null, dadosExistentes = null, divergente = null;
  if(_gdriveToken && cpfForm) {
    try {
      const folderId = await gdriveGetFolder();
      const lista = await gdriveListarArquivos(folderId, f.cpf);
      for(const arq of lista) {
        const dados = await gdriveCarregarArquivo(arq.id);
        const cpfDentro = ((((dados._p1||{}).cpf)||dados.cpf)||"").replace(/\D/g,"");
        if(cpfDentro===cpfForm) { existente = arq; dadosExistentes = dados; break; }
        if(!divergente) divergente = {arq, cpfDentro, nomeDentro:(((dados._p1||{}).nome)||dados.paciente||"").trim()};
      }
    } catch(e) { console.error("Erro ao verificar arquivo existente:", e); }
  }
  if(existente) {
    const dadosComForm = {...dadosExistentes, _p1:{...(dadosExistentes._p1||p1Novo), ...camposForm}};
    aplicarPacienteSalvo(dadosComForm, existente, {p1:setP1,p2:setP2,p3:setP3,p4:setP4State}, {p3,p4:p4State});
    _lastSyncHash = ""; // força o próximo salvamento automático a gravar o cadastro atualizado (com cópia de segurança antes)
    showToast("Paciente já existia — abri o cadastro salvo, com avaliação e procedimentos, e atualizei com os dados do formulário.");
    return;
  }
  // Paciente novo: telas 2, 3 e 4 começam em branco — nunca herdam as do paciente que estava aberto.
  const p2b = p2EmBranco(), p3b = p3EmBranco(p3), p4b = p4EmBranco(p4State);
  setP1(p1Novo); _setP2Raw(p2b); setP3(p3b); setP4State(p4b);
  driveDesvincular();
  if(divergente) {
    // Nada é gravado até o usuário escolher. O dono verdadeiro do conteúdo tem outro arquivo?
    let donoTemOutro = true;
    try {
      if(divergente.cpfDentro) {
        const fid = await gdriveGetFolder();
        donoTemOutro = (await gdriveListarArquivos(fid, divergente.cpfDentro)).some(x=>x.id!==divergente.arq.id);
      }
    } catch(e) { donoTemOutro = true; }
    setConflitoArq({
      nome:p1Novo.nome, nomeDentro:divergente.nomeDentro, cpfDentro:divergente.cpfDentro, donoTemOutro,
      onResolver: async()=>{
        setConflitoArq(null);
        try {
          const r = await gdriveResolverArquivoMisturado(divergente.arq, divergente.cpfDentro, divergente.nomeDentro, donoTemOutro);
          showToast(r==="renomeado" ? "Arquivo antigo renomeado com o CPF de "+(divergente.nomeDentro||"seu dono")+". Salvando "+p1Novo.nome+" como paciente nova…" : "Arquivo antigo movido para a pasta de revisão. Salvando "+p1Novo.nome+" como paciente nova…");
          await salvarNoDriveAgora(p1Novo, p2b, p3b, p4b);
        } catch(e) { showToast("Não foi possível corrigir: "+e.message,"error"); }
      },
      onCancelar: ()=>{ setConflitoArq(null); showToast("Nada foi alterado no Drive. Os dados do formulário continuam na tela, sem salvar.","error"); },
    });
    return;
  }
  if(_gdriveToken) salvarNoDriveAgora(p1Novo, p2b, p3b, p4b);
}}/>}
      {pag==="p2"&&<P2 data={p2} setData={setP2}/>}
      {pag==="p4"&&(()=>{
        const ajR = p3.relatorioAjustes;
        const editadasR = secoesEditadasRel(ajR);
        if(!editadasR.length) return null;
        const defR = secoesDefasadasRel(ajR, fpRelatorio(p2,p3,p4State));
        const alerta = defR.length>0;
        return (
          <div className="no-print" style={{maxWidth:900,margin:"8px auto 0",padding:"0 16px"}}>
            <div style={{display:"flex",alignItems:"center",gap:10,flexWrap:"wrap",padding:"8px 12px",borderRadius:8,fontSize:11,lineHeight:1.5,background:alerta?"#FFF8E1":GOLD_PALE,border:"1px solid "+(alerta?"#E0B84C":BORDER),color:alerta?"#7A5C00":"#5C4A2A"}}>
              <span style={{flex:1,minWidth:200}}>{alerta?"⚠ O Relatório tem texto editado à mão que ficou diferente deste orçamento: "+defR.map(id=>NOMES_SECOES_REL[id]).join(", ")+".":"✎ O Relatório tem texto editado à mão ("+editadasR.map(id=>NOMES_SECOES_REL[id]).join(", ")+"). Mudanças aqui não alteram esses trechos."}</span>
              <span onClick={()=>setPag("rel")} style={{padding:"4px 10px",borderRadius:14,border:"1px solid "+(alerta?"#7A5C00":GOLD_DARK),color:alerta?"#7A5C00":GOLD_DARK,fontWeight:700,cursor:"pointer",whiteSpace:"nowrap"}}>Abrir Relatório</span>
            </div>
          </div>
        );
      })()}
      {pag==="p4"&&<P4 onTotalChange={(total) => { setP4Total(total); if(total > 0) sp3("vb", String(total)); else if(p3.vb === String(p4Total)) sp3("vb",""); }} p4State={p4State} setP4State={setP4State} modelos={modelos} setModelos={setModelos} p3={p3} setP3={v=>setP3(prev=>({...prev,...v}))}/>}
      {pag==="p4"&&(p3.modoRel==="soma"||p3.modoRel==="ambos")&&(
        <div style={{maxWidth:620,margin:"0 auto",padding:"0 16px 90px"}}>
          <div onClick={()=>setShowCalcGeral(true)} style={{display:"flex",alignItems:"center",justifyContent:"space-between",padding:"14px 18px",background:PURPLE,color:"#fff",borderRadius:8,cursor:"pointer",marginTop:8}}>
            <div>
              <div style={{fontSize:10,letterSpacing:2,textTransform:"uppercase",opacity:0.8}}>Calculadora — Orçamento Geral</div>
              <div style={{fontSize:13,fontWeight:700,marginTop:2}}>{p4Total>0?fmt(p4Total):"Toque para configurar"}</div>
            </div>
            <div style={{fontSize:18}}>→</div>
          </div>
        </div>
      )}
      {showCalcGeral && (
        <div style={{position:"fixed",top:0,left:0,right:0,bottom:0,background:"rgba(0,0,0,0.6)",zIndex:500,display:"flex",alignItems:"center",justifyContent:"center",padding:16}} onClick={()=>setShowCalcGeral(false)}>
          <div onClick={e=>e.stopPropagation()} style={{background:CREAM,borderRadius:8,width:"100%",maxWidth:540,maxHeight:"90vh",overflowY:"auto",boxShadow:"0 8px 40px rgba(0,0,0,0.4)",display:"flex",flexDirection:"column"}}>
            <div style={{background:"#3D1F4E",padding:"14px 20px",display:"flex",alignItems:"center",justifyContent:"space-between",borderRadius:"8px 8px 0 0",flexShrink:0}}>
              <div style={{fontSize:11,letterSpacing:2,textTransform:"uppercase",color:GOLD_LIGHT}}>Calculadora — Orçamento Geral</div>
              <span onClick={()=>setShowCalcGeral(false)} style={{cursor:"pointer",color:"#9A8060",fontSize:20,lineHeight:1}}>✕</span>
            </div>
            <div style={{overflowY:"auto",flex:1,padding:"14px 16px"}}>
              <P3
        vb={p3.vb || (p4Total > 0 ? String(p4Total) : "")} setVb={v=>sp3("vb",v)}
        ds={p3.ds} setDs={v=>sp3("ds",v)}
        dc={p3.dc} setDc={v=>sp3("dc",v)}
        fc={p3.fc} setFc={v=>sp3("fc",v)}
        fa={p3.fa} setFa={v=>sp3("fa",v)}
        bm={p3.bm} setBm={v=>sp3("bm",v)}
        bp={p3.bp} setBp={v=>sp3("bp",v)}
        bj={p3.bj} setBj={v=>sp3("bj",v)}
        bi={p3.bi} setBi={v=>sp3("bi",v)}
        ci={p3.ci} setCi={v=>sp3("ci",v)}
        cp={p3.cp} setCp={v=>sp3("cp",v)}
        tb={p3.tb} setTb={v=>sp3("tb",v)}
        entrada={p3.entrada} setEntrada={v=>sp3("entrada",v)}
        entradaTipo={p3.entradaTipo} setEntradaTipo={v=>sp3("entradaTipo",v)}
        entradaVal={p3.entradaVal} setEntradaVal={v=>sp3("entradaVal",v)}
        saldoTipo={p3.saldoTipo} setSaldoTipo={v=>sp3("saldoTipo",v)}
        ct={!!p3.ct} setCt={v=>sp3("ct",v)} bt={!!p3.bt} setBt={v=>sp3("bt",v)}
        bpSel={p3.bpSel||""} setBpSel={v=>sp3("bpSel",v)}
        cpSel={p3.cpSel||""} setCpSel={v=>sp3("cpSel",v)}
        planoExterno={p3.plano||"dias14"} setPlanoExterno={v=>sp3("plano",v)}
        p3QuemPaga={p3.quemPaga||"comprador"} setP3QuemPaga={v=>sp3("quemPaga",v)}
        boletoComDesconto={p3.boletoComDesconto||false} setBoletoComDesconto={v=>sp3("boletoComDesconto",v)}
        p4State={p4State}
        modoRel={p3.modoRel||"soma"} setModoRel={v=>sp3("modoRel",v)}
      />
            </div>
          </div>
        </div>
      )}
      {pag==="p3"&&<P3
        vb={p3.vb || (p4Total > 0 ? String(p4Total) : "")} setVb={v=>sp3("vb",v)}
        ds={p3.ds} setDs={v=>sp3("ds",v)}
        dc={p3.dc} setDc={v=>sp3("dc",v)}
        fc={p3.fc} setFc={v=>sp3("fc",v)}
        fa={p3.fa} setFa={v=>sp3("fa",v)}
        bm={p3.bm} setBm={v=>sp3("bm",v)}
        bp={p3.bp} setBp={v=>sp3("bp",v)}
        bj={p3.bj} setBj={v=>sp3("bj",v)}
        bi={p3.bi} setBi={v=>sp3("bi",v)}
        ci={p3.ci} setCi={v=>sp3("ci",v)}
        cp={p3.cp} setCp={v=>sp3("cp",v)}
        tb={p3.tb} setTb={v=>sp3("tb",v)}
        entrada={p3.entrada} setEntrada={v=>sp3("entrada",v)}
        entradaTipo={p3.entradaTipo} setEntradaTipo={v=>sp3("entradaTipo",v)}
        entradaVal={p3.entradaVal} setEntradaVal={v=>sp3("entradaVal",v)}
        saldoTipo={p3.saldoTipo} setSaldoTipo={v=>sp3("saldoTipo",v)}
        ct={!!p3.ct} setCt={v=>sp3("ct",v)} bt={!!p3.bt} setBt={v=>sp3("bt",v)}
        bpSel={p3.bpSel||""} setBpSel={v=>sp3("bpSel",v)}
        cpSel={p3.cpSel||""} setCpSel={v=>sp3("cpSel",v)}
        planoExterno={p3.plano||"dias14"} setPlanoExterno={v=>sp3("plano",v)}
        p3QuemPaga={p3.quemPaga||"comprador"} setP3QuemPaga={v=>sp3("quemPaga",v)}
        boletoComDesconto={p3.boletoComDesconto||false} setBoletoComDesconto={v=>sp3("boletoComDesconto",v)}
        p4State={p4State}
        modoRel={p3.modoRel||"soma"} setModoRel={v=>sp3("modoRel",v)}
      />}
      {pag==="rel"&&<Relatorio p1={p1} p2={p2} p3={p3} p4State={p4State} onSetModoRel={v=>sp3("modoRel",v)} onAjustesChange={v=>sp3("relatorioAjustes",v)} onOrdemAlternativasChange={v=>sp3("ordemAlternativas",v)} onSalvar={()=>{
  const dup = verificarDuplicata(p1);
  if(dup) {
    setModalSalvar({
      msg: "Já existe um atendimento salvo para este paciente.",
      onSobrepor: ()=>{ setModalSalvar(null); salvarRelatorio(p1,p2,p3,p4State,true); setRelatorioSalvo(true); setTimeout(()=>setRelatorioSalvo(false),3000); },
      onDuplicar: ()=>{ setModalSalvar(null); salvarRelatorio(p1,p2,p3,p4State,false); setRelatorioSalvo(true); setTimeout(()=>setRelatorioSalvo(false),3000); },
      onCancelar: ()=>setModalSalvar(null),
    });
  } else {
    salvarRelatorio(p1,p2,p3,p4State,false);
    setRelatorioSalvo(true);setTimeout(()=>setRelatorioSalvo(false),3000);
  }
}} salvoOk={relatorioSalvo} onCarregarDrive={(r,arq)=>{
  aplicarPacienteSalvo(r, arq, {p1:setP1,p2:setP2,p3:setP3,p4:setP4State}, {p3,p4:p4State});
  setPag("p1");
}}/>}
      {pag==="p5"&&<Prontuario p1={p1} equipeGlobal={equipeGlobal}/>}
      {ABA_ARQUIVO_ATIVA&&pag==="arq"&&<Arquivo onCarregar={(r,arq)=>{
        aplicarPacienteSalvo(r, arq, {p1:setP1,p2:setP2,p3:setP3,p4:setP4State}, {p3,p4:p4State});
        setPag("p1");
      }}/>}
      {/* Botão desfazer flutuante por aba */}
      {(()=>{
        const mapa = {p1:[desfazerP1,podeDesfazerP1],p2:[desfazerP2,podeDesfazerP2],p3:[desfazerP3,podeDesfazerP3],p4:[desfazerP4,podeDesfazerP4]};
        const [fn, pode] = mapa[pag]||[null,false];
        if(!fn||!pode) return null;
        return(
          <div className="no-print" onClick={fn} style={{
            position:"fixed",bottom:120,right:16,zIndex:200,
            background:"rgba(44,24,16,0.92)",color:GOLD_LIGHT,
            borderRadius:20,padding:"7px 13px",fontSize:10,fontWeight:600,
            cursor:"pointer",boxShadow:"0 2px 8px rgba(0,0,0,0.3)",
            display:"flex",alignItems:"center",gap:5,border:"1px solid "+GOLD_DARK,
          }}>↩ Desfazer</div>
        );
      })()}


      {/* Modal Sobrepor / Duplicar / Cancelar */}
      {modalSalvar&&(
        <div style={{position:"fixed",top:0,left:0,right:0,bottom:0,background:"rgba(0,0,0,0.5)",zIndex:700,display:"flex",alignItems:"center",justifyContent:"center",padding:16}}>
          <div style={{background:"#fff",borderRadius:10,padding:28,maxWidth:380,width:"90%",boxShadow:"0 8px 32px rgba(0,0,0,0.3)"}}>
            <div style={{fontSize:15,fontWeight:700,color:GOLD_DARK,marginBottom:8}}>Arquivo já existe</div>
            <div style={{fontSize:12,color:"#5C4A2A",marginBottom:22,lineHeight:1.6}}>{modalSalvar.msg}</div>
            <div style={{display:"flex",flexDirection:"column",gap:8}}>
              <div onClick={modalSalvar.onSobrepor} style={{padding:"12px 16px",background:GOLD_DARK,color:"#fff",borderRadius:6,cursor:"pointer",fontSize:13,fontWeight:700,textAlign:"center"}}>
                Sobrepor
              </div>
              <div onClick={modalSalvar.onDuplicar} style={{padding:"12px 16px",background:"#fff",color:GOLD_DARK,border:"1.5px solid "+GOLD,borderRadius:6,cursor:"pointer",fontSize:13,fontWeight:600,textAlign:"center"}}>
                Duplicar (salvar como cópia)
              </div>
              <div onClick={modalSalvar.onCancelar} style={{padding:"12px 16px",background:"#fff",color:"#9A8060",border:"1px solid "+BORDER,borderRadius:6,cursor:"pointer",fontSize:12,textAlign:"center"}}>
                Cancelar
              </div>
            </div>
          </div>
        </div>
      )}

      {conflitoArq&&(
        <div style={{position:"fixed",top:0,left:0,right:0,bottom:0,background:"rgba(0,0,0,0.5)",zIndex:700,display:"flex",alignItems:"center",justifyContent:"center",padding:16}}>
          <div style={{background:"#fff",borderRadius:10,padding:28,maxWidth:400,width:"90%",boxShadow:"0 8px 32px rgba(0,0,0,0.3)"}}>
            <div style={{fontSize:15,fontWeight:700,color:GOLD_DARK,marginBottom:8}}>Arquivo com dono diferente</div>
            <div style={{fontSize:12,color:"#5C4A2A",marginBottom:12,lineHeight:1.6}}>
              O Drive tem um arquivo com o CPF de <b>{conflitoArq.nome}</b> no nome, mas o conteúdo é de <b>{conflitoArq.nomeDentro||"outra pessoa"}</b> (CPF {conflitoArq.cpfDentro||"não informado"}).
            </div>
            <div style={{fontSize:12,color:"#5C4A2A",marginBottom:22,lineHeight:1.6}}>
              {(conflitoArq.cpfDentro && !conflitoArq.donoTemOutro)
                ? "Esse é o único arquivo de "+(conflitoArq.nomeDentro||"seu dono")+": será renomeado com o CPF correto, sem apagar nada."
                : "O arquivo será movido, sem apagar, para a pasta \""+GDRIVE_REVISAO_FOLDER_NAME+"\"."}
              {" "}Depois, {conflitoArq.nome} é salva como paciente nova.
            </div>
            <div style={{display:"flex",flexDirection:"column",gap:8}}>
              <div onClick={conflitoArq.onResolver} style={{padding:"12px 16px",background:GOLD_DARK,color:"#fff",borderRadius:6,cursor:"pointer",fontSize:13,fontWeight:700,textAlign:"center"}}>
                Corrigir e salvar {conflitoArq.nome} como nova
              </div>
              <div onClick={conflitoArq.onCancelar} style={{padding:"12px 16px",background:"#fff",color:"#9A8060",border:"1px solid "+BORDER,borderRadius:6,cursor:"pointer",fontSize:12,textAlign:"center"}}>
                Agora não
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Popup de boas-vindas — conectar Drive + status Firebase */}
      {showWelcome&&!driveLogado&&pag==="p1"&&(
        <div style={{position:"fixed",top:0,left:0,right:0,bottom:0,background:"rgba(0,0,0,0.6)",zIndex:700,display:"flex",alignItems:"center",justifyContent:"center",padding:16}}>
          <div style={{background:"#fff",borderRadius:12,padding:28,maxWidth:380,width:"90%",textAlign:"center",boxShadow:"0 8px 40px rgba(0,0,0,0.3)"}}>
            <LogoIntegra cor="roxo" altura={68} style={{margin:"0 auto 14px"}}/>
            <div style={{fontSize:12,color:"#5C4A2A",lineHeight:1.6,marginBottom:16}}>Conecte sua conta Google para salvar atendimentos em nuvem com segurança.</div>

            {/* Status Firebase */}
            <div style={{padding:"10px 14px",background:fb.fbConectado?"#E8F5E9":"#FFF8E1",border:"1px solid "+(fb.fbConectado?"#4CAF50":"#FFB74D"),borderRadius:6,marginBottom:16,display:"flex",alignItems:"center",gap:8,justifyContent:"center"}}>
              <div style={{width:10,height:10,borderRadius:"50%",background:fb.fbConectado?"#4CAF50":"#FFB74D",boxShadow:fb.fbConectado?"0 0 6px #4CAF50":"none"}}/>
              <span style={{fontSize:11,fontWeight:600,color:fb.fbConectado?"#2E7D32":"#E65100"}}>{fb.fbConectado?"Rede sincronizada: "+fb.fbSessao:"Conectando à rede..."}</span>
            </div>

            <div onClick={async()=>{try{await gdriveEnsureScript();await gdriveLogin();setShowWelcome(false);}catch(e){alert(e.message.includes("cancelado")||e.message.includes("access_denied")?"Use uma conta autorizada: integratrindade@gmail.com, arthurarioli@hotmail.com ou arthurfloripa.aac@gmail.com":"Erro: "+e.message);}}} style={{padding:"14px",background:GOLD_DARK,color:"#fff",borderRadius:6,cursor:"pointer",fontSize:13,fontWeight:700,marginBottom:10,display:"flex",alignItems:"center",justifyContent:"center",gap:8}}>
              <svg width="16" height="16" viewBox="0 0 48 48"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>
              Conectar com Google
            </div>
            <div onClick={()=>setShowWelcome(false)} style={{padding:"10px",color:"#9A8060",cursor:"pointer",fontSize:11}}>
              Pular por agora →
            </div>
          </div>
        </div>
      )}
      {showConfigs&&<Configs onClose={()=>setShowConfigs(false)}/>}
      <nav className="no-print" style={{display:"flex",position:"fixed",bottom:0,left:0,right:0,background:CREAM,borderTop:"2px solid "+GOLD,zIndex:100,boxShadow:"0 -2px 12px rgba(0,0,0,0.1)"}}>
        {[
          {id:"p1",icon:"1",label:"Paciente",grupo:"a"},
          {id:"p5",icon:"2",label:"Prontuário Clínico",grupo:"a"},
          {id:"p2",icon:"3",label:"Avaliação",grupo:"b"},
          {id:"p4",icon:"4",label:"Procedimentos/Orçamento",grupo:"b"},
          {id:"p3",icon:"",label:"Orçamento",hidden:true},
          {id:"rel",icon:"5",label:"Relatório",grupo:"b"},
          {id:"arq",icon:"📁",label:"Arquivo",grupo:"c"},
        ].filter(tab=>!tab.hidden&&(tab.id!=="arq"||ABA_ARQUIVO_ATIVA)).map((tab,idx,arr)=>{
          const CORES = {a:{cor:GOLD_DARK,corPale:GOLD_PALE,corAtivo:GOLD},b:{cor:PURPLE,corPale:PURPLE_BORDER,corAtivo:PURPLE_LIGHT},c:{cor:NEUTRO,corPale:NEUTRO_PALE,corAtivo:NEUTRO_LIGHT}};
          const {cor,corPale,corAtivo} = CORES[tab.grupo];
          const ativo = pag===tab.id;
          const anterior = arr[idx-1];
          const divisor = anterior&&anterior.grupo!==tab.grupo;
          return (
          <button key={tab.id} style={{flex:1,padding:"8px 2px 10px",border:"none",borderLeft:divisor?"1px solid "+BORDER:"none",background:ativo?cor:"transparent",color:ativo?"#fff":cor,fontFamily:"inherit",fontSize:11,fontWeight:700,letterSpacing:"0.5px",textTransform:"uppercase",cursor:"pointer",borderTop:ativo?"3px solid "+corAtivo:"3px solid transparent",display:"flex",flexDirection:"column",alignItems:"center",gap:3,transition:"all 0.15s"}} onClick={()=>setPag(tab.id)}>
            <span style={{fontSize:tab.icon.length>1?16:15,fontWeight:800,width:28,height:28,borderRadius:"50%",display:"flex",alignItems:"center",justifyContent:"center",background:ativo?"#fff":corPale,color:cor,boxShadow:ativo?"0 2px 6px rgba(122,96,32,0.3)":"none"}}>{tab.icon}</span>
            <span style={{fontSize:10}}>{tab.label}</span>
          </button>
          );
        })}
        <button style={{padding:"8px 10px 10px",border:"none",background:"transparent",color:GOLD_DARK,fontFamily:"inherit",fontSize:18,cursor:"pointer",borderTop:"3px solid transparent"}} onClick={()=>setShowConfigs(true)}>⚙</button>
      </nav>
      <div className="no-print" style={{textAlign:"center",fontSize:8,color:"#ccc",padding:"2px 0"}}>v9.0</div>
    </div>
  );
}

export default App;
