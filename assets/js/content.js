'use strict';

/*
 * Renders the Projects section from data/projects.json (edited in the CMS).
 * If the file cannot be loaded, the projects already written in index.html
 * stay visible, so the page never breaks.
 */
(function () {
  const list = document.querySelector('.project-list');
  const filterList = document.querySelector('.filter-list');
  const selectList = document.querySelector('.select-list');
  if (!list || !filterList || !selectList) return;

  function make(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function filterButton(label, active) {
    const li = make('li', 'filter-item');
    const button = make('button', active ? 'active' : '', label);
    button.setAttribute('data-filter-btn', '');
    li.appendChild(button);
    return li;
  }

  function selectButton(label) {
    const li = make('li', 'select-item');
    const button = make('button', '', label);
    button.setAttribute('data-select-item', '');
    li.appendChild(button);
    return li;
  }

  function projectCard(item, categoryLabel) {
    const link = (item.links && (item.links.live || item.links.github)) || '';

    const li = make('li', 'project-item active');
    li.setAttribute('data-filter-item', '');
    li.setAttribute('data-category', categoryLabel.toLowerCase());

    const anchor = make('a');
    if (link) {
      anchor.href = link;
      anchor.target = '_blank';
      anchor.rel = 'noopener noreferrer';
    }

    const figure = make('figure', 'project-img');
    const iconBox = make('div', 'project-item-icon-box');
    const icon = document.createElement('ion-icon');
    icon.setAttribute('name', 'eye-outline');
    iconBox.appendChild(icon);

    const image = make('img');
    image.src = item.image;
    image.alt = item.imageAlt || item.title;
    image.loading = 'lazy';

    figure.appendChild(iconBox);
    figure.appendChild(image);

    anchor.appendChild(figure);
    anchor.appendChild(make('h3', 'project-title', item.title));
    anchor.appendChild(make('p', 'project-category', item.description || ''));
    li.appendChild(anchor);
    return li;
  }

  function render(data) {
    const categories = Array.isArray(data.categories) ? data.categories : [];
    const items = Array.isArray(data.items) ? data.items : [];
    if (!items.length) return;

    const labels = new Map(categories.map((category) => [category.id, category.label]));
    const used = categories.filter((category) => items.some((item) => item.category === category.id));

    filterList.replaceChildren(filterButton('All', true), ...used.map((c) => filterButton(c.label, false)));
    selectList.replaceChildren(selectButton('All'), ...used.map((c) => selectButton(c.label)));
    list.replaceChildren(...items.map((item) => projectCard(item, labels.get(item.category) || item.category)));

    const selectValue = document.querySelector('[data-selecct-value]');
    if (selectValue) selectValue.textContent = 'Select category';
  }

  fetch('data/projects.json', { cache: 'no-cache' })
    .then((response) => {
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return response.json();
    })
    .then(render)
    .catch((error) => console.warn('Using built-in projects:', error));
})();
