import { findJsSink } from "#analysis/jsFlow";
import { standardHooks } from "#core/hooks";
import type { PageScript } from "#core/types";

const HOOKS = standardHooks(() => undefined);

// "MRK" is the value.
async function sinkOf(...scripts: Array<string | PageScript>): Promise<string | undefined> {
  const page = scripts.map((script) => (typeof script === "string" ? { text: script } : script));
  const found = await findJsSink(page, "MRK", HOOKS);
  return found && `${found.sink.kind} ${found.sink.name}${found.sink.atStart ? "" : ", inside"}`;
}

const HTML = "html innerHTML";
const INSIDE = "html innerHTML, inside";

describe("a value is followed to a sink", () => {
  test.each([
    ["an object property", `var c={q:"MRK"};x.innerHTML=c.q`, HTML],
    ["nested and quoted keys", `var c={"a":{"b":[1,{"q":"MRK"}]}};x.innerHTML=c.a["b"][1].q`, HTML],
    ["shorthand", `var q="MRK";var c={a:1,q};x.innerHTML=c.q`, HTML],
    ["a property set later", `var c={};c.q="MRK";x.innerHTML=c.q`, HTML],
    ["a second variable", `var a="MRK";var b=a;x.innerHTML=b`, HTML],
    ["a chained assignment", `a=b="MRK";x.innerHTML=a`, HTML],
    ["part of an object", `var c={s:{q:"MRK"}};var s=c.s;x.innerHTML=s.q`, HTML],
    ["a template literal", 'var t="MRK";x.innerHTML=`<b>${t}</b>`', INSIDE],
    ["markup built in steps", `var h="<ul>";var a="MRK";h+="<li>"+a;x.innerHTML=h`, INSIDE],
    ["a default", `var c={q:"MRK"};var v=c.q||"";x.innerHTML=v`, HTML],
    ["a fallback", `var v=window.v||"MRK";x.innerHTML=v`, HTML],
    ["a condition's branch", `var c={q:"MRK"};x.innerHTML=c.q?c.q:"none"`, HTML],
    ["a condition's other branch", `var c={q:"MRK"};x.innerHTML=a?"none":c.q`, HTML],
    ["brackets", `var c={q:"MRK"};x.innerHTML=(c.q)`, HTML],
    ["a comment in between", `var c={/* q */q:"MRK"};x.innerHTML=/* now */c.q`, HTML],
    ["an optional chain", `var c={q:"MRK"};x.innerHTML=c?.q`, HTML],
    ["lines without semicolons", `var c={q:"MRK"}\nx.innerHTML=c.q\nvar d=1`, HTML],
    ["a use in a function", `function f(){x.innerHTML=c.q}\nvar c={q:"MRK"};f()`, HTML],
    [
      "code run as a string",
      `var c={q:"MRK"};setTimeout("go('"+c.q+"')")`,
      "code setTimeout, inside",
    ],
    ["a minified name used twice", `!function(){var t=1}();var t="MRK";x.innerHTML=t`, HTML],
  ])("through %s", async (_what, script, sink) => {
    expect(await sinkOf(script)).toBe(sink);
  });

  test.each([
    ["a function's argument", `function s(m){x.innerHTML=m}s("MRK")`],
    ["a function defined after the call", `s("MRK");function s(m){x.innerHTML=m}`],
    ["a second argument", `function s(a,m){x.innerHTML=m}s([1,2],"MRK")`],
    ["a function expression", `var s=function(m){x.innerHTML=m};s("MRK")`],
    ["an arrow function", `const s=(m)=>{x.innerHTML=m};s("MRK")`],
    ["an arrow function without brackets", `const s=m=>x.innerHTML=m;s("MRK")`],
    ["an object's method", `var app={render(m){x.innerHTML=m}};app.render("MRK")`],
    ["an object's function", `var app={render:function(m){x.innerHTML=m}};app.render("MRK")`],
    ["a function set on an object", `app.render=function(m){x.innerHTML=m};app.render("MRK")`],
    ["an object argument", `function r(o){x.innerHTML=o.q}r({a:1,q:"MRK"})`],
    ["an immediately called function", `(function(c){x.innerHTML=c.q})({q:"MRK"})`],
    ["an immediately called arrow function", `((c)=>{x.innerHTML=c.q})({q:"MRK"})`],
    ["two functions", `function a(m){b(m)}function b(n){x.innerHTML=n}a("MRK")`],
    ["a class's field", `class A{constructor(m){this.m=m}show(){x.innerHTML=this.m}}new A("MRK")`],
  ])("through %s", async (_what, script) => {
    expect(await sinkOf(script)).toBe(HTML);
  });

  test.each([
    ["an object", `var c={a:{q:"MRK"}};const {q}=c.a;x.innerHTML=q`],
    ["a renamed property", `var c={q:"MRK"};const {q:t}=c;x.innerHTML=t`],
    ["a quoted key", `var c={"a-b":"MRK"};const {"a-b":t}=c;x.innerHTML=t`],
    ["a default", `var c={q:"MRK"};const {r=1,q:t="none"}=c;x.innerHTML=t`],
    ["a nested object", `var c={a:{q:"MRK"}};const {a:{q}}=c;x.innerHTML=q`],
    ["an array", `var c=["a","MRK"];const [,q]=c;x.innerHTML=q`],
    ["the rest", `var c={r:1,q:"MRK"};const {r,...s}=c;x.innerHTML=s.q`],
    ["an assignment", `var q,c={q:"MRK"};({q}=c);x.innerHTML=q`],
    ["a parameter", `function s({m}){x.innerHTML=m}s({m:"MRK"})`],
    ["an arrow function's parameter", `const s=({a:{m}},k)=>{x.innerHTML=m};s({a:{m:"MRK"}})`],
    ["window, in a function", `window.S={p:{q:"MRK"}};(()=>{let {q}=window.S.p;x.innerHTML=q})()`],
  ])("taken out of %s", async (_what, script) => {
    expect(await sinkOf(script)).toBe(HTML);
  });

  test("across scripts", async () => {
    expect(await sinkOf(`var t="MRK"`, `x.innerHTML=t`)).toBe(HTML);
    expect(
      await sinkOf(
        `window.S={"a":{"q":"MRK"}}`,
        `(function(){var s=window.S;x.innerHTML=s.a.q})()`,
      ),
    ).toBe(HTML);
    expect(await sinkOf(`function s(m){x.innerHTML=m}`, `s("MRK")`)).toBe(HTML);
    expect(await sinkOf(`function s(){x.innerHTML=S.q}`, `var S={q:"MRK"};s()`)).toBe(HTML);
  });

  test("a script's own source, straight from the literal", async () => {
    const made = `var s=document.createElement("script")`;
    expect(await sinkOf(`${made};s.src="MRK"`)).toBe("url script.src");
  });

  test("the best of several sinks, with the place that feeds it", async () => {
    const page = [
      { text: `var a="MRK";x.textContent=a` },
      { text: `var c="MRK";location=c;x.innerHTML=c` },
    ];
    expect(await findJsSink(page, "MRK", HOOKS)).toEqual({
      place: 1,
      sink: { kind: "html", name: "innerHTML", atStart: true },
    });
  });

  test("the quote of the attribute the page's own markup puts it in", async () => {
    const page = [{ text: `var c={q:"MRK"};x.innerHTML="<a title='"+c.q+"'>"` }];
    expect((await findJsSink(page, "MRK", HOOKS))?.sink).toMatchObject({ quote: "'" });
  });

  test.each([
    [`<a title= "`, '"'],
    [`<a title="it's" rel='`, "'"],
    [`<a title="a>b" rel="`, '"'],
    [`<b title="a">it's `, undefined],
    [`1 < 2 and "`, undefined],
    [`<a title=a rel=`, undefined],
    [`<a "`, undefined],
  ])("the quote open after %s", async (markup, quote) => {
    const page = [{ text: `var c={q:"MRK"};x.innerHTML=${JSON.stringify(markup)}+c.q` }];
    expect((await findJsSink(page, "MRK", HOOKS))?.sink.quote).toBe(quote);
  });

  test("a URL it sets the start of, before one it is inside", async () => {
    const inside = `a.href="/item/"+t`;
    expect(await sinkOf(`var t="MRK";${inside};location=t`)).toBe("url location");
    expect(await sinkOf(`var t="MRK";location=t;${inside}`)).toBe("url location");
  });

  test("statements that no semicolon separates", async () => {
    expect(await sinkOf(`var t="MRK"\nx.innerHTML=t\n!function(){}()`)).toBe(HTML);
    expect(await sinkOf(`var t="MRK"\nx.innerHTML=t\n{f()}`)).toBe(HTML);
    expect(await sinkOf(`var i=0,t="MRK"\ni++\nx.innerHTML=t`)).toBe(HTML);
  });
});

describe("parsed JSON", () => {
  function block(text: string, jsonId = "data"): PageScript {
    return { text, jsonId };
  }
  test.each([
    ["by id", `x.innerHTML=JSON.parse(document.getElementById("data").textContent).q`],
    [
      "by selector",
      `var e=document.querySelector("#data");var j=JSON.parse(e.innerHTML);x.innerHTML=j.q`,
    ],
    ["by the global its id names", `x.innerHTML=JSON.parse(data.textContent).q`],
    ["with jQuery", `var j=$.parseJSON($("#data").html());x.innerHTML=j.q`],
  ])("a JSON block read %s", async (_how, script) => {
    expect(await sinkOf(block(`{"p":"\\"","q":"MRK"}`), script)).toBe(HTML);
  });

  test("JSON text in a string", async () => {
    const page = [
      { text: `var d=JSON.parse("{\\"a\\":[{\\"q\\":\\"x MRK\\"}]}");x.innerHTML=d.a[0].q` },
    ];
    expect((await findJsSink(page, "MRK", HOOKS))?.sink).toEqual({
      kind: "html",
      name: "innerHTML",
      atStart: false,
      isJsonInString: true,
    });
  });

  test("a JSON block that no script reads, or reads elsewhere, is safe", async () => {
    const data = block(`{"q":"MRK","r":"a"}`);
    expect(await sinkOf(data, `x.innerHTML="a"`)).toBeUndefined();
    expect(await sinkOf(data, `x.innerHTML=JSON.parse(data.textContent).r`)).toBeUndefined();
    expect(await sinkOf(data, `x.textContent=data.textContent`)).toBeUndefined();
    expect(
      await sinkOf(block(`{"q":"MRK"}`, ""), `x.innerHTML=JSON.parse(d.textContent).q`),
    ).toBeUndefined();
    expect(
      await sinkOf(block(`{"MRK":1}`), `x.innerHTML=JSON.parse(data.textContent).q`),
    ).toBeUndefined();
    const other = { text: `{"q":"a"}`, jsonId: "other" };
    const read = `var o=JSON.parse(document.getElementById("other").textContent);x.innerHTML=o.q`;
    expect(await sinkOf(data, other, read)).toBeUndefined();
  });
});

describe("sinks a value reaches in steps", () => {
  function wrap(use: string): string {
    return `var c={u:"MRK"};${use}`;
  }
  test.each([
    [`location.href=c.u`, "url location.href"],
    [`location=c.u`, "url location"],
    [`location.replace(c.u)`, "url location.replace"],
    [`window.open(c.u)`, "url window.open"],
    [`link.href=c.u`, "url link.href"],
    [`document.getElementById("a").href=c.u`, "url document.getElementById.href"],
    [`var n=document.createElement("a");n.href=c.u`, "url n.href"],
    [`a.setAttribute("HREF",c.u)`, "url setAttribute href"],
    [`b.setAttribute("formaction",c.u)`, "url setAttribute formaction"],
    [`f.setAttribute("srcdoc",c.u)`, "html setAttribute srcdoc"],
    [`a.setAttribute("onclick",c.u)`, "code setAttribute onclick"],
    [`$("#a").attr("href",c.u)`, "url attr href"],
    [`form.action=c.u`, "url form.action"],
    [`frame.src=c.u`, "url frame.src"],
    [`var n=document.createElement("script");n.src=c.u`, "url script.src"],
    [`import(c.u)`, "url import"],
    [`open(c.u)`, "url open"],
    [`$el.html(c.u)`, "html $el.html"],
    [`a.setAttributeNS(null,"href",c.u);a.href=c.u`, "url a.href"],
    [`var n=document.createElement("script");n.innerHTML=c.u;x.appendChild(n)`, "code innerHTML"],
    [`var n=document.createElement("div");n.innerHTML=c.u`, HTML],
    [`document.body.innerHTML=c.u`, HTML],
    [`x.setHTMLUnsafe(c.u)`, "html setHTMLUnsafe"],
    [`x.insertAdjacentHTML("beforeend",c.u)`, "html insertAdjacentHTML"],
    [`$("#x").html(c.u)`, "html $.html"],
    [`$("<b>"+c.u+"</b>")`, "html $, inside"],
    [
      `x.append(...new DOMParser().parseFromString(c.u,"text/html").body.childNodes)`,
      "html parseFromString",
    ],
    [
      `var d=new DOMParser().parseFromString(c.u,"text/html");x.appendChild(document.importNode(d.body,true))`,
      "html parseFromString",
    ],
    [`x.innerHTML=new DOMParser().parseFromString(c.u,"text/html").body.innerHTML`, HTML],
  ])("%s", async (use, sink) => {
    expect(await sinkOf(wrap(use))).toBe(sink);
  });

  test.each([
    `x.textContent=c.u`,
    `x.append(c.u)`,
    `$("#x").text(c.u)`,
    `$("#"+c.u)`,
    `function $(s){return document.querySelector(s)}$(c.u)`,
    `function open(u){show(u)}open(c.u)`,
    `var item={};item.href=c.u`,
    `item.location=c.u`,
    `this.href=c.u`,
    `var i=new Image();i.src=c.u`,
    `document.createElement("img").src=c.u`,
    `var css=document.createElement("link");css.href=c.u`,
    `img.setAttribute("src",c.u)`,
    `a.setAttribute("title",c.u)`,
    `a.setAttribute(name,c.u)`,
    `options.action=c.u`,
    `cssLink.href=c.u`,
    `db.open(c.u)`,
    `loader.import(c.u)`,
    `list.html(c.u)`,
    `el$.html(c.u)`,
    `$("#x").data("href",c.u)`,
    `config.attr("href",c.u)`,
    `setTimeout(f,c.u)`,
    `eval(code,c.u)`,
    `eval(c)`,
    `new Foo(c.u)`,
    `var n=new Foo;n.src=c.u`,
    `var n=new Image;n.src=c.u`,
    `function f(){var n=document.createElement("a")}var n=make();n.href=c.u`,
    `x.append(new DOMParser().parseFromString(c.u,"text/xml").documentElement)`,
    `x.append(reader.parse(c.u,"text/html"))`,
    `"abc".replace(c.u,"")`,
    `x.append(document.createTextNode(c.u))`,
    `x.textContent=new DOMParser().parseFromString(c.u,"text/html").body.textContent`,
    `new DOMParser().parseFromString(c.u,"text/xml")`,
    `var p=new DOMParser().parseFromString(c.u,"text/html");console.log(p)`,
    `e.textContent=c.u;x.innerHTML=e.innerHTML`,
    `var n=document.createElement("textarea");n.innerHTML=c.u;x.textContent=n.value`,
    `var n=document.createElement("style");n.innerHTML=c.u;x.appendChild(n)`,
    `var d=document.implementation.createHTMLDocument("");d.body.innerHTML=c.u;x.textContent=d.body.textContent`,
    `document.implementation.createHTMLDocument("").body.innerHTML=c.u`,
    `location.hash=c.u;x.innerHTML=location.hash`,
  ])("safe: %s", async (use) => {
    expect(await sinkOf(wrap(use))).toBeUndefined();
  });
});

describe("a value that does not arrive, or not as it was", () => {
  test.each([
    ["another property", `var c={q:"MRK",r:"a"};x.innerHTML=c.r`],
    ["another object", `var c={q:"MRK"},o={q:"a"};x.innerHTML=o.q`],
    ["the object itself", `var c={q:"MRK"};x.innerHTML=c`],
    ["an unknown key", `var c={q:"MRK"};x.innerHTML=c[k]`],
    [
      "an escaping function",
      `function e(s){return s.replace(/</g,"&lt;")}var c={q:"MRK"};x.innerHTML=e(c.q)`,
    ],
    [
      "an escape in place",
      `function e(s){return s.replace(/</g,"&lt;")}var t="MRK";t=e(t);x.innerHTML=t`,
    ],
    ["an escape in a property", `var c={q:"MRK"};c.q=encodeURIComponent(c.q);x.innerHTML=c.q`],
    ["an escape in the function", `function s(m){m=esc(m);x.innerHTML=m}s("MRK")`],
    ["a method call", `var c={q:"MRK"};x.innerHTML=c.q.replace(/</g,"&lt;")`],
    ["a template's method call", 'var t="MRK";x.innerHTML=`<b>${t}</b>`.replace(/</g,"")'],
    ["a sanitizer", `var c={q:"MRK"};x.innerHTML=DOMPurify.sanitize(c.q)`],
    ["the length", `var c={q:"MRK"};x.innerHTML=c.q.length`],
    ["a character", `var c={q:"MRK"};x.innerHTML=c.q[0]`],
    ["a condition", `var c={q:"MRK"};x.innerHTML=c.q?"yes":"no"`],
    ["a comparison", `var c={q:"MRK"};x.innerHTML=c.q==="a"?"yes":"no"`],
    ["the other side of a comparison", `var t="MRK";x.innerHTML="a"===t`],
    ["a negation", `var t="MRK";x.innerHTML=!t`],
    ["a product", `var t="MRK";x.innerHTML=t*2`],
    ["an overwritten variable", `var t="MRK";t="a";x.innerHTML=t`],
    ["a reassigned object", `var c={q:"MRK"};c={q:"a"};x.innerHTML=c.q`],
    ["a parameter of the same name", `var t="MRK";function f(t){x.innerHTML=t}f("a")`],
    ["a local of the same name", `var t="MRK";(function(){var t="a";x.innerHTML=t})()`],
    ["a block's own variable", `{let t="MRK"}x.innerHTML=t`],
    ["a caught error", `var e="MRK";try{f()}catch(e){x.innerHTML=e}`],
    ["a destructured name", `var q="MRK";function f({q}){x.innerHTML=q}f({q:1})`],
    ["a key of the same name", `var q="MRK",c={q:"a"};x.innerHTML=c.q`],
    ["another property taken out", `var c={q:"MRK",r:"a"};const {r,q}=c;x.innerHTML=r`],
    ["a renamed property's own name", `var q="a",c={q:"MRK"};const {q:t}=c;x.innerHTML=q`],
    ["another item taken out", `var c=["a","MRK"];const [q,t]=c;x.innerHTML=q`],
    ["an item of a shifted rest", `var c=["a","MRK"];const [q,...t]=c;x.innerHTML=t[1]`],
    ["another parameter's property", `function s({m,n}){x.innerHTML=n}s({m:"MRK",n:"a"})`],
    ["a computed key taken out", `var c={q:"MRK"};const {[k]:t}=c;x.innerHTML=t`],
    ["an item set in a list", `var l=[],c={q:"MRK"};l[q]=c;x.innerHTML=q`],
    ["another function's variable", `function f(){var t="MRK"}var t="a";x.innerHTML=t`],
    ["another argument", `function s(a,m){x.innerHTML=m}s("MRK","b")`],
    [
      "another class's field",
      `class A{constructor(m){this.m=m}}class B{f(){x.innerHTML=this.m}}new A("MRK")`,
    ],
    [
      "another function's this",
      `function A(m){this.m=m}function B(){x.innerHTML=this.m}new A("MRK")`,
    ],
    ["a local that is no property of window", `function f(){var t="MRK"}x.innerHTML=window.t`],
    ["a word that only contains the name", `var t="MRK";x.innerHTML=tt+a.t+$t`],
    ["a tagged template", 'var t="MRK";x.innerHTML=html`<b>${t}</b>`'],
    ["a use before the value", `x.innerHTML=t;var t="MRK"`],
    ["a returned value", `function f(){return "MRK"}x.innerHTML=g()`],
    ["a comment", `var t="MRK";/*x.innerHTML=t*/`],
    ["a key", `var c={"MRK":1};x.innerHTML=c`],
    ["a computed key", `var c={};c["MRK"]="a";x.innerHTML=c`],
  ])("%s", async (_what, script) => {
    expect(await sinkOf(script)).toBeUndefined();
  });

  test("a variable kept apart by a module, or overwritten by a later script", async () => {
    const own = { text: `var t="MRK"`, isModule: true };
    expect(await sinkOf(own, `x.innerHTML=t`)).toBeUndefined();
    expect(await sinkOf(`var t="MRK"`, `t="a"`, `x.innerHTML=t`)).toBeUndefined();
    expect(await sinkOf(`x.innerHTML=t`, `var t="MRK"`)).toBeUndefined();
  });

  test("an assignment that may not run keeps the value", async () => {
    expect(await sinkOf(`var t="MRK";if(a)t="b";x.innerHTML=t`)).toBe(HTML);
    expect(await sinkOf(`var t="MRK";if(a){t="b"}x.innerHTML=t`)).toBe(HTML);
    expect(await sinkOf(`var t="MRK";a&&(t="b");x.innerHTML=t`)).toBe(HTML);
  });
});

test("scripts that do not parse, or define things in terms of themselves, end", async () => {
  expect(await sinkOf(`var a="MRK";a=a+a;b=a;a=b;c={a,b};a=c;x.innerHTML=a`)).toBeUndefined();
  expect(await sinkOf(`function f(m){g(m)}function g(m){f(m)}f("MRK")`)).toBeUndefined();
  expect(await sinkOf(`var t="MRK`)).toBeUndefined();
  expect(await sinkOf(`}})(t="MRK";x.innerHTML=t`)).toBe(HTML);
  expect(await sinkOf('var t=`${`${"MRK"}', "x.innerHTML=t")).toBeUndefined();
  expect(await findJsSink([], "MRK", HOOKS)).toBeUndefined();
});
