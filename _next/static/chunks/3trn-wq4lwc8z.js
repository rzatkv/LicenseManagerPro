(()=>{"use strict";(globalThis.TURBOPACK||(globalThis.TURBOPACK=[])).push(["object"==typeof document?document.currentScript:void 0,56423,a=>{var b=a.i(56420);let c={name:"book-open",size:24,node:[["path",{d:"M12 5v16",key:"1f6ucr"}],["path",{d:"M20.001 19A2 2 0 0 0 22 17V5a2 2 0 0 0-1.999-2L16 3.002A5 5 0 0 0 12 5a5 5 0 0 0-4-2H4a2 2 0 0 0-2 2v12a2 2 0 0 0 1.999 2H8a5 5 0 0 1 4 2 5 5 0 0 1 4-2z",key:"1hjely"}]]};c.node;let d=(0,b.f)(c);a.s(["f",0,d],56423)},89664,a=>{var b=a.i(56420);let c={name:"check",size:24,node:[["path",{d:"M20 6 9 17l-5-5",key:"1gmf2c"}]]};c.node;let d=(0,b.f)(c);a.s(["f",0,d],89664)},58072,a=>{var b=a.i(56420);let c={name:"code",size:24,node:[["path",{d:"m16 18 6-6-6-6",key:"eg8j8"}],["path",{d:"m8 6-6 6 6 6",key:"ppft3o"}]]};c.node;let d=(0,b.f)(c);a.s(["f",0,d],58072)},8734,a=>{var b=a.i(56420);let c={name:"copy",size:24,node:[["rect",{width:"14",height:"14",x:"8",y:"8",rx:"2",ry:"2",key:"17jyea"}],["path",{d:"M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2",key:"zix9uf"}]]};c.node;let d=(0,b.f)(c);a.s(["f",0,d],8734)},30274,a=>{var b=a.i(56420);let c={name:"send",size:24,node:[["path",{d:"M10.03 15.76a3 3 0 0 0-1.8-1.8l-5.71-2.08a1 1 0 0 1 .1-1.8l17-7a1 1 0 0 1 1.3 1.3l-7 17a1 1 0 0 1-1.86-.04z",key:"16rpl6"}],["path",{d:"M20.7 3.3 9.34 14.66",key:"zlf921"}]]};c.node;let d=(0,b.f)(c);a.s(["f",0,d],30274)},8536,a=>{var b=a.i(56420);let c={name:"triangle-exclamation-point",size:24,node:[["path",{d:"m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3",key:"wmoenq"}],["path",{d:"M12 9v4",key:"juzpu7"}],["path",{d:"M12 17h.01",key:"p32p05"}]],aliases:["alert-triangle","triangle-alert"]};c.node;let d=(0,b.f)(c);a.s(["f",0,d])},34683,a=>{var b=a.i(8536);a.s(["f",()=>b.f])},26545,a=>{var b=a.i(43476),c=a.i(71645),d=a.i(19988),e=a.i(1308),f=a.i(92603),g=a.i(56423),h=a.i(30274),i=a.i(59888),j=a.i(34683),k=a.i(58072);function l({text:a,label:c}){let{t:f}=(0,d.b)();return(0,b.jsxs)(b.Fragment,{children:[(0,b.jsxs)("div",{className:"docs-sample-head",children:[c?(0,b.jsx)("span",{className:"docs-sample-lang",children:c}):(0,b.jsx)("span",{}),(0,b.jsx)(e.f,{text:a,label:f("common.copy")})]}),(0,b.jsx)("pre",{children:a})]})}let m=["overview","request","response","errors","samples"],n={overview:(0,b.jsx)(g.f,{size:16}),request:(0,b.jsx)(h.f,{size:16}),response:(0,b.jsx)(i.f,{size:16}),errors:(0,b.jsx)(j.f,{size:16}),samples:(0,b.jsx)(k.f,{size:16})},o=["curl","python","javascript","php","go"],p=`{
  "key": "LIC-XXXX-XXXX-XXXX",
  "domain": "example.com",
  "install_path": "/var/www/app"
}`,q=`{
  "valid": true,
  "detail": "License is valid",
  "license": {
    "product": "CRM Suite",
    "product_id": 1,
    "billing_cycle": "annual",
    "status": "active",
    "expires_at": "2027-12-15T00:00:00",
    "max_activations": 1,
    "activations": 0
  },
  "grace": false,
  "warnings": []
}`,r=`{
  "valid": false,
  "detail": "License has expired",
  "license": { "...": "..." },
  "grace": false,
  "warnings": []
}`;function s(){let{t:a}=(0,d.b)(),[e,g]=(0,c.useState)("overview"),[h,i]=(0,c.useState)("curl"),j=window.location?window.location.origin:"https://panel.example.com",k={curl:`curl -X POST ${j}/api/licenses/validate \\
  -H "Content-Type: application/json" \\
  -d '{"key": "LIC-XXXX-XXXX-XXXX", "domain": "example.com", "install_path": "/var/www/app"}'`,python:`import requests

resp = requests.post(
    "${j}/api/licenses/validate",
    json={"key": "LIC-XXXX-XXXX-XXXX", "domain": "example.com"},
    timeout=15,
)
data = resp.json()
if data["valid"]:
    pass  # unlock the product
else:
    print(data["detail"])`,javascript:`const res = await fetch("${j}/api/licenses/validate", {
  method: "POST",
  headers: {"Content-Type": "application/json"},
  body: JSON.stringify({key: "LIC-XXXX-XXXX-XXXX", domain: "example.com"}),
});
const data = await res.json();
if (data.valid) {
  // unlock the product
} else {
  console.warn(data.detail);
}`,php:`<?php
$ch = curl_init('${j}/api/licenses/validate');
curl_setopt_array($ch, [
    CURLOPT_POST => true,
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_HTTPHEADER => ['Content-Type: application/json'],
    CURLOPT_POSTFIELDS => json_encode([
        'key' => 'LIC-XXXX-XXXX-XXXX',
        'domain' => 'example.com',
    ]),
]);
$data = json_decode(curl_exec($ch), true);
curl_close($ch);
if (!empty($data['valid'])) {
    // unlock the product
}`,go:`package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
)

func main() {
	body, _ := json.Marshal(map[string]string{
		"key": "LIC-XXXX-XXXX-XXXX", "domain": "example.com",
	})
	resp, err := http.Post("${j}/api/licenses/validate",
		"application/json", bytes.NewReader(body))
	if err != nil {
		panic(err)
	}
	defer resp.Body.Close()
	var out struct {
		Valid  bool   \`json:"valid"\`
		Detail string \`json:"detail"\`
	}
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		panic(err)
	}
	fmt.Println(out.Valid, out.Detail)
}`};return(0,b.jsxs)("div",{className:"docs-container page-enter",children:[(0,b.jsx)("h1",{className:"gradient-text",children:a("docs.title")}),(0,b.jsx)("p",{className:"docs-subtitle",children:a("docs.subtitle")}),(0,b.jsx)("div",{className:"docs-tabs",role:"tablist",children:m.map(c=>(0,b.jsxs)("button",{type:"button",role:"tab","aria-selected":e===c,className:`docs-tab${e===c?" active":""}`,onClick:()=>g(c),children:[n[c],(0,b.jsx)("span",{children:a(`docs.tabs.${c}`)})]},c))}),"overview"===e&&(0,b.jsxs)("section",{className:"docs-section glass-card",role:"tabpanel",children:[(0,b.jsx)("h2",{children:a("docs.onlyTitle")}),(0,b.jsx)("p",{children:a("docs.onlyText")}),(0,b.jsx)("p",{className:"docs-path",children:(0,b.jsx)("code",{children:"POST /api/licenses/validate"})}),(0,b.jsx)("h3",{children:a("docs.authTitle")}),(0,b.jsx)("p",{children:a("docs.authText")}),(0,b.jsx)("h3",{children:a("docs.panelTitle")}),(0,b.jsx)("p",{children:a("docs.panelText")}),(0,b.jsx)("h3",{children:a("docs.limitsTitle")}),(0,b.jsx)("p",{children:a("docs.limitsText")})]}),"request"===e&&(0,b.jsxs)("section",{className:"docs-section glass-card",role:"tabpanel",children:[(0,b.jsx)("h2",{children:a("docs.requestTitle")}),(0,b.jsx)("p",{className:"docs-path",children:(0,b.jsxs)("code",{children:["POST ",j,"/api/licenses/validate"]})}),(0,b.jsx)("p",{children:a("docs.requestText")}),(0,b.jsxs)("table",{className:"rich-table",children:[(0,b.jsx)("thead",{children:(0,b.jsxs)("tr",{children:[(0,b.jsx)("th",{children:a("docs.field")}),(0,b.jsx)("th",{children:a("docs.required")}),(0,b.jsx)("th",{children:a("docs.description")})]})}),(0,b.jsxs)("tbody",{children:[(0,b.jsxs)("tr",{children:[(0,b.jsx)("td",{children:(0,b.jsx)("code",{children:"key"})}),(0,b.jsx)("td",{children:a("common.yes")}),(0,b.jsx)("td",{children:a("docs.fieldKey")})]}),(0,b.jsxs)("tr",{children:[(0,b.jsx)("td",{children:(0,b.jsx)("code",{children:"domain"})}),(0,b.jsx)("td",{children:a("common.no")}),(0,b.jsx)("td",{children:a("docs.fieldDomain")})]}),(0,b.jsxs)("tr",{children:[(0,b.jsx)("td",{children:(0,b.jsx)("code",{children:"install_path"})}),(0,b.jsx)("td",{children:a("common.no")}),(0,b.jsx)("td",{children:a("docs.fieldInstallPath")})]}),(0,b.jsxs)("tr",{children:[(0,b.jsx)("td",{children:(0,b.jsx)("code",{children:"ip"})}),(0,b.jsx)("td",{children:a("common.no")}),(0,b.jsx)("td",{children:a("docs.fieldIp")})]})]})]}),(0,b.jsx)(l,{text:p,label:"JSON"})]}),"response"===e&&(0,b.jsxs)("section",{className:"docs-section glass-card",role:"tabpanel",children:[(0,b.jsx)("h2",{children:a("docs.responseTitle")}),(0,b.jsx)("p",{children:a("docs.responseText")}),(0,b.jsxs)("table",{className:"rich-table",children:[(0,b.jsx)("thead",{children:(0,b.jsxs)("tr",{children:[(0,b.jsx)("th",{children:a("docs.field")}),(0,b.jsx)("th",{children:a("docs.description")})]})}),(0,b.jsxs)("tbody",{children:[(0,b.jsxs)("tr",{children:[(0,b.jsx)("td",{children:(0,b.jsx)("code",{children:"valid"})}),(0,b.jsx)("td",{children:a("docs.respValid")})]}),(0,b.jsxs)("tr",{children:[(0,b.jsx)("td",{children:(0,b.jsx)("code",{children:"detail"})}),(0,b.jsx)("td",{children:a("docs.respDetail")})]}),(0,b.jsxs)("tr",{children:[(0,b.jsx)("td",{children:(0,b.jsx)("code",{children:"license"})}),(0,b.jsx)("td",{children:a("docs.respLicense")})]}),(0,b.jsxs)("tr",{children:[(0,b.jsx)("td",{children:(0,b.jsx)("code",{children:"grace"})}),(0,b.jsx)("td",{children:a("docs.respGrace")})]}),(0,b.jsxs)("tr",{children:[(0,b.jsx)("td",{children:(0,b.jsx)("code",{children:"warnings"})}),(0,b.jsx)("td",{children:a("docs.respWarnings")})]})]})]}),(0,b.jsx)("h3",{children:a("docs.responseValid")}),(0,b.jsx)(l,{text:q,label:"JSON"}),(0,b.jsx)("h3",{children:a("docs.responseInvalid")}),(0,b.jsx)(l,{text:r,label:"JSON"}),(0,b.jsx)("p",{children:a("docs.responseNote")})]}),"errors"===e&&(0,b.jsxs)("section",{className:"docs-section glass-card",role:"tabpanel",children:[(0,b.jsx)("h2",{children:a("docs.errorsTitle")}),(0,b.jsx)("p",{children:a("docs.errorsText")}),(0,b.jsxs)("table",{className:"rich-table",children:[(0,b.jsx)("thead",{children:(0,b.jsxs)("tr",{children:[(0,b.jsx)("th",{children:a("docs.detailValue")}),(0,b.jsx)("th",{children:a("docs.description")})]})}),(0,b.jsxs)("tbody",{children:[(0,b.jsxs)("tr",{children:[(0,b.jsx)("td",{children:(0,b.jsx)("code",{children:"License is valid"})}),(0,b.jsx)("td",{children:a("docs.errValid")})]}),(0,b.jsxs)("tr",{children:[(0,b.jsx)("td",{children:(0,b.jsx)("code",{children:"License key not found"})}),(0,b.jsx)("td",{children:a("docs.errNotFound")})]}),(0,b.jsxs)("tr",{children:[(0,b.jsx)("td",{children:(0,b.jsx)("code",{children:"License has expired"})}),(0,b.jsx)("td",{children:a("docs.errExpired")})]}),(0,b.jsxs)("tr",{children:[(0,b.jsx)("td",{children:(0,b.jsx)("code",{children:"License is inactive / revoked"})}),(0,b.jsx)("td",{children:a("docs.errInactive")})]}),(0,b.jsxs)("tr",{children:[(0,b.jsx)("td",{children:(0,b.jsx)("code",{children:"domain not allowed"})}),(0,b.jsx)("td",{children:a("docs.errDomain")})]}),(0,b.jsxs)("tr",{children:[(0,b.jsx)("td",{children:(0,b.jsx)("code",{children:"ip not allowed"})}),(0,b.jsx)("td",{children:a("docs.errIp")})]}),(0,b.jsxs)("tr",{children:[(0,b.jsx)("td",{children:(0,b.jsx)("code",{children:"install path not allowed"})}),(0,b.jsx)("td",{children:a("docs.errPath")})]}),(0,b.jsxs)("tr",{children:[(0,b.jsx)("td",{children:(0,b.jsx)("code",{children:"blocked: blacklisted"})}),(0,b.jsx)("td",{children:a("docs.errBlacklist")})]})]})]}),(0,b.jsx)("h3",{children:a("docs.httpTitle")}),(0,b.jsxs)("table",{className:"rich-table",children:[(0,b.jsx)("thead",{children:(0,b.jsxs)("tr",{children:[(0,b.jsx)("th",{children:a("docs.httpStatus")}),(0,b.jsx)("th",{children:a("docs.description")})]})}),(0,b.jsxs)("tbody",{children:[(0,b.jsxs)("tr",{children:[(0,b.jsx)("td",{children:(0,b.jsx)("code",{children:"200"})}),(0,b.jsx)("td",{children:a("docs.http200")})]}),(0,b.jsxs)("tr",{children:[(0,b.jsx)("td",{children:(0,b.jsx)("code",{children:"422"})}),(0,b.jsx)("td",{children:a("docs.http422")})]}),(0,b.jsxs)("tr",{children:[(0,b.jsx)("td",{children:(0,b.jsx)("code",{children:"429"})}),(0,b.jsx)("td",{children:a("docs.http429")})]}),(0,b.jsxs)("tr",{children:[(0,b.jsx)("td",{children:(0,b.jsx)("code",{children:"503"})}),(0,b.jsx)("td",{children:a("docs.http503")})]})]})]})]}),"samples"===e&&(0,b.jsxs)("section",{className:"docs-section glass-card",role:"tabpanel",children:[(0,b.jsx)("h2",{children:a("docs.samplesTitle")}),(0,b.jsx)("p",{children:a("docs.samplesText")}),(0,b.jsx)(f.f,{value:h,options:o.map(b=>({value:b,label:a(`docs.langs.${b}`)})),onChange:i}),(0,b.jsx)(l,{text:k[h],label:a(`docs.langs.${h}`)})]})]})}a.s(["default",0,function(){return(0,b.jsx)(s,{})}],26545)},1308,a=>{var b=a.i(43476),c=a.i(71645),d=a.i(8734),e=a.i(89664),f=a.i(19988);a.s(["f",0,function({text:a,label:g}){let{t:h}=(0,f.b)(),[i,j]=(0,c.useState)(!1);return(0,b.jsx)("button",{type:"button",className:`copy-btn${i?" copied":""}`,onClick:async()=>{let b=String(a??"");try{if(navigator.clipboard&&navigator.clipboard.writeText)await navigator.clipboard.writeText(b);else{let a=document.createElement("textarea");a.value=b,document.body.appendChild(a),a.select(),document.execCommand("copy"),document.body.removeChild(a)}j(!0),setTimeout(()=>j(!1),2e3)}catch(a){}},children:i?(0,b.jsxs)(b.Fragment,{children:[(0,b.jsx)(e.f,{size:14}),h("common.copied")]}):g?(0,b.jsxs)(b.Fragment,{children:[(0,b.jsx)(d.f,{size:14}),g]}):(0,b.jsx)(d.f,{size:14})})}])},92603,a=>{var b=a.i(43476),c=a.i(71645),d=a.i(74080),e=a.i(16327),f=a.i(89664),g=a.i(81058);a.s(["f",0,function({options:a,value:h,onChange:i,ariaLabel:j}){let[k,l]=(0,c.useState)(!1),[m,n]=(0,c.useState)(null),o=(0,c.useRef)(null),p=(0,c.useRef)(null),q=a.find(a=>a.value===h)||a[0],r=()=>{if(k)return void l(!1);let a=o.current?o.current.getBoundingClientRect():null;a&&(n({top:a.bottom+4,left:a.left,width:a.width,maxHeight:Math.max(160,Math.min(320,window.innerHeight-a.bottom-16))}),l(!0))};return(0,g.w)([o,p],()=>l(!1),{enabled:k,closeOnScroll:!0,scrollInsideRefs:[p]}),(0,c.useEffect)(()=>{if(!k||!p.current)return;let a=p.current.querySelector(".tab-dropdown-option.active");a&&a.focus()},[k]),(0,b.jsxs)("div",{className:"tab-dropdown",children:[(0,b.jsxs)("button",{type:"button",ref:o,className:"tab-dropdown-btn","aria-haspopup":"listbox","aria-expanded":k,"aria-label":j,onClick:r,onKeyDown:a=>{("ArrowDown"===a.key||"ArrowUp"===a.key)&&(a.preventDefault(),k||r())},children:[(0,b.jsxs)("span",{className:"tab-dropdown-current",children:[q&&q.icon,(0,b.jsx)("span",{children:q?q.label:""})]}),(0,b.jsx)(e.f,{size:16,className:`tab-dropdown-chevron${k?" open":""}`})]}),k&&m&&(0,d.createPortal)((0,b.jsx)("div",{className:"tab-dropdown-list",role:"listbox","aria-label":j,ref:p,onKeyDown:a=>{if("ArrowDown"!==a.key&&"ArrowUp"!==a.key)return;a.preventDefault();let b=p.current?[...p.current.querySelectorAll("button")]:[];if(0===b.length)return;let c=b.indexOf(document.activeElement),d="ArrowDown"===a.key?(c+1)%b.length:(c-1+b.length)%b.length;b[d].focus()},style:{top:m.top,left:m.left,width:m.width,maxHeight:m.maxHeight},children:a.map(a=>(0,b.jsxs)("button",{type:"button",role:"option","aria-selected":a.value===h,className:`tab-dropdown-option${a.value===h?" active":""}`,onClick:()=>{i(a.value),l(!1)},children:[a.icon,(0,b.jsx)("span",{children:a.label}),a.value===h&&(0,b.jsx)(f.f,{size:14,className:"tab-dropdown-check"})]},a.value))}),document.body)]})}])}]);})()