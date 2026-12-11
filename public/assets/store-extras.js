const safeText = (value, limit=180) => String(value ?? "").slice(0,limit);
const safeHref = (item) => {
  if(item.target_type === "product" && item.target_id) return `/?product=${encodeURIComponent(item.target_id)}`;
  if(item.target_type === "promotion" && item.target_id) return `#offer-${encodeURIComponent(item.target_id)}`;
  if(item.target_type === "offers") return "#offers";
  if(item.target_type === "url") { try { const u=new URL(item.target_id); return u.protocol==="https:"?u.href:"#"; } catch { return "#"; } }
  return "#";
};
const isInSchedule = item => {
  const now=Date.now(), start=item.starts_at?Date.parse(item.starts_at):0, end=item.ends_at?Date.parse(item.ends_at):Infinity;
  return item.enabled!==false && (!start||now>=start) && (!end||now<end);
};
(async () => {
  try {
    const response = await fetch("/.netlify/functions/homepage-config", { cache: "no-store" });
    if (!response.ok) return;
    const settings = (await response.json()).settings || {};
    const hero = settings.hero || {};
    const title = document.querySelector("#home h1");
    const subtitle = document.querySelector("#home .hero-copy p");
    if (title && typeof hero.title === "string") title.textContent = safeText(hero.title,100);
    if (subtitle && typeof hero.subtitle === "string") subtitle.textContent = safeText(hero.subtitle,240);
    if (typeof settings.announcement === "string" && settings.announcement.trim()) {
      const bar = document.createElement("div"); bar.id="lamsaAnnouncement"; bar.className="announcement-bar"; bar.textContent=safeText(settings.announcement,180);
      document.querySelector("main")?.prepend(bar);
    }
    const raw=settings.sections;
    const items=Array.isArray(raw)?raw.map((id,i)=>({id,sort_order:i,enabled:true})):Array.isArray(raw?.items)?raw.items:[];
    const host=document.querySelector("#home");
    const map={categories:document.querySelector("#categories"),offers:document.querySelector("#offers"),products:document.querySelector("#products"),trust:document.querySelector(".trust-strip")};
    const ordered=items.filter(isInSchedule).sort((a,b)=>(a.sort_order||0)-(b.sort_order||0));
    if(raw && !Array.isArray(raw) && Array.isArray(raw.items)){
      for(const [key,section] of Object.entries(map)) if(!items.some(item=>item.id===key)) section?.classList.add("hidden");
    }
    for(const item of items){
      const section=map[item.id];
      if(section){
        section.classList.toggle("hidden",!isInSchedule(item));
        const heading=section.querySelector("h2,h3");
        if(heading&&item.title)heading.textContent=safeText(item.title,100);
      }
    }
    for(const item of ordered){ if(map[item.id]&&host)host.append(map[item.id]); }
    // Custom sections support an ImageKit banner and a selected product collection.
    const custom=ordered.filter(x=>x.kind==="custom");
    const customNodes=new Map();
    if(custom.length&&host){
      let productRows=[];
      if(custom.some(x=>(x.product_ids||[]).length)){
        try{const r=await fetch("/.netlify/functions/products",{cache:"no-store"});if(r.ok)productRows=(await r.json()).products||[];}catch{}
      }
      for(const item of custom){
        const section=document.createElement("section");section.className="store-section custom-home-section";section.dataset.sectionId=item.id;
        const h=document.createElement("h2");h.textContent=safeText(item.title||"قسم لمسة",100);section.append(h);
        if(item.image_url&&/^https:\/\//i.test(item.image_url)){
          const a=document.createElement("a");a.href=safeHref(item);a.className="homepage-custom-banner";
          const img=document.createElement("img");img.loading="lazy";img.decoding="async";img.src=item.image_url;img.alt=h.textContent;a.append(img);section.append(a);
        }
        const selected=(item.product_ids||[]).map(id=>productRows.find(p=>p.id===id||p.num===id)).filter(p=>p&&p.status==="available");
        if(selected.length){
          const grid=document.createElement("div");grid.className="products-grid";
          for(const p of selected){const a=document.createElement("a");a.className="homepage-featured-product";a.href=`/?product=${encodeURIComponent(p.num||p.id)}`;
            if(p.mainImage){const img=document.createElement("img");img.loading="lazy";img.src=p.mainImage;img.alt=safeText(p.name,100);a.append(img);}
            const name=document.createElement("strong");name.textContent=safeText(p.name,100);const price=document.createElement("span");price.textContent=`${Number(p.price||0).toLocaleString("en-US")} ريال يمني`;a.append(name,price);grid.append(a);}
          section.append(grid);
        }
        customNodes.set(item.id,section);
      }
    }
    for(const item of ordered){const node=map[item.id]||customNodes.get(item.id);if(node&&host)host.append(node);}
  } catch { /* Optional homepage configuration must never block the storefront. */ }
})();
