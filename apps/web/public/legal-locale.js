(() => {
  const key = 'watch:locale:v1';
  const requested = new URLSearchParams(location.search).get('lang');
  let locale = requested === 'ru' || requested === 'en' ? requested : localStorage.getItem(key);
  if (locale !== 'ru' && locale !== 'en') locale = navigator.languages?.some((value) => value.toLowerCase().startsWith('ru')) ? 'ru' : 'en';
  localStorage.setItem(key, locale); document.documentElement.lang = locale;
  const switcher = document.createElement('div'); switcher.className = 'legal-language-switcher'; switcher.setAttribute('role','group'); switcher.setAttribute('aria-label','Language');
  for (const value of ['ru','en']) { const button=document.createElement('button'); button.type='button'; button.textContent=value.toUpperCase(); button.setAttribute('aria-pressed',String(locale===value)); button.onclick=()=>{localStorage.setItem(key,value);const url=new URL(location.href);url.searchParams.set('lang',value);location.replace(url)};switcher.append(button) }
  (document.querySelector('.site-header') || document.body).append(switcher);
  if (locale !== 'en') return;
  fetch('/legal-en.json').then((response)=>response.json()).then((dictionary)=>{
    const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT|NodeFilter.SHOW_ELEMENT); const nodes=[]; while(walker.nextNode()) nodes.push(walker.currentNode);
    for(const node of nodes){if(node.nodeType===Node.TEXT_NODE){const source=node.data.trim();if(source&&dictionary[source])node.data=node.data.replace(source,dictionary[source])}else for(const attribute of ['aria-label','title','placeholder','alt','content']){const source=node.getAttribute?.(attribute);if(source&&dictionary[source])node.setAttribute(attribute,dictionary[source])}}
    document.title=dictionary[document.title]||document.title;
  });
})();
