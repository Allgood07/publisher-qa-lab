import { expect, test } from '../support/fixtures/index.ts';
import type { PublisherApi } from '../support/clients/publisher-api.ts';
import type { Publication } from '../support/publication.ts';

const v1 = { title: 'Выпуск V1', body: 'Опубликована утренняя программа.' };
const v2 = { title: 'Выпуск V2', body: 'Дневная программа на согласовании.' };
const v3 = { title: 'Выпуск V3', body: 'Вечерняя программа согласована.' };

async function readState(api: PublisherApi) {
  const [editor, draft, published] = await Promise.all([api.readEditor(), api.readPreview(), api.readPublic()]);
  for (const response of [editor, draft, published]) expect(response.status(), response.url()).toBe(200);
  return {
    revision: editor.headers()['x-draft-revision'],
    draft: await draft.text(),
    published: await published.text(),
  };
}

function expectArticle(html: string, { title, body }: Publication) {
  expect(html).toContain(`<h1>${title}</h1>`);
  expect(html).toMatch(new RegExp(`<p\\b[^>]*>${body.replaceAll('.', '\\.')}</p>`));
}

async function prepare(api: PublisherApi) {
  expect((await api.saveDraft(v1)).status()).toBe(303);
  expect((await api.publish('1')).status()).toBe(303);
  expect((await api.saveDraft({ ...v2, baseRevision: '1' })).status()).toBe(303);
  expect((await api.saveDraft({ ...v3, baseRevision: '2' })).status()).toBe(303);
  const state = await readState(api);
  expect(state.revision).toBe('3');
  expectArticle(state.draft, v3);
  expectArticle(state.published, v1);
  for (const { title, body } of [v2, v3]) {
    expect(state.published).not.toContain(title);
    expect(state.published).not.toContain(body);
  }
  return state;
}

test('Устаревшая ревизия публикации даёт 409 без изменений', async ({ publisherApi }) => {
  const before = await prepare(publisherApi);
  const rejected = await publisherApi.publish('2');
  expect.soft(rejected.status()).toBe(409);
  expect.soft(rejected.headers().location).toBeUndefined();
  expect(await readState(publisherApi)).toEqual(before);
});

test('Публикация требует ровно одну корректную ревизию', async ({ publisherApi }) => {
  const before = await prepare(publisherApi);
  for (const form of ['', 'baseRevision=', 'baseRevision=no', 'baseRevision=03', 'baseRevision=3&baseRevision=3']) {
    const rejected = await publisherApi.publishEncoded(form);
    expect.soft(rejected.status(), `Тело формы: ${form || '(отсутствует)'}`).toBe(400);
    expect.soft(rejected.headers().location).toBeUndefined();
    expect.soft(await readState(publisherApi)).toEqual(before);
  }
});

test('Актуальная ревизия публикует сохранённый снимок, а не поля запроса', async ({ publisherApi }) => {
  const before = await prepare(publisherApi);
  const result = await publisherApi.publishEncoded(new URLSearchParams({
    baseRevision: '3', title: 'Несохранённый заголовок', body: 'Несохранённый текст',
  }).toString());
  expect(result.status()).toBe(303);
  expect(result.headers().location).toBe('/editor?notice=published');
  const after = await readState(publisherApi);
  expect(after.revision).toBe(before.revision);
  expect(after.draft).toBe(before.draft);
  expectArticle(after.published, v3);
  for (const value of [v1.title, v1.body, v2.title, v2.body, 'Несохранённый заголовок', 'Несохранённый текст']) {
    expect(after.published).not.toContain(value);
  }
});
