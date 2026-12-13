import { expect, test } from '../support/fixtures/index.ts';
import { expectContent } from '../support/assertions.ts';
import { EditorPage } from '../support/pages/editor-page.ts';

const v1 = { title: 'Утренний выпуск', body: 'Экскурсия начнётся утром.' };
const v2 = { title: 'Дневная программа', body: 'Встречаемся у фонтана.' };
const v3 = { title: 'Вечерняя программа', body: 'Сбор у входа в музей.' };

test('Устаревшая вкладка не публикует V3, пока автор не откроет её и не подтвердит публикацию', async ({
  context, editor: a, withVisitor, publisherApi,
}) => {
  const expectGuestV1 = () => withVisitor(async (guest) => {
    const response = await guest.openPublic();
    expect(response?.status()).toBe(200);
    // Capture both observed fields before asserting, including on the unfixed server.
    await test.info().attach('guest-content', { contentType: 'application/json', body: JSON.stringify({
      title: await guest.heading.textContent(), body: await guest.paragraph.textContent(),
    }) });
    await expectContent(guest, v1);
    const html = await response!.text();
    for (const { title, body } of [v2, v3]) {
      expect(html).not.toContain(title);
      expect(html).not.toContain(body);
      await expect(guest.page.locator('body')).not.toContainText(title);
      await expect(guest.page.locator('body')).not.toContainText(body);
    }
  });

  await test.step('Публикуем V1 и сверяем оба поля у гостя', async () => {
    expect((await a.open())?.status()).toBe(200);
    await a.saveDraft(v1);
    await expect(a.status).toHaveText('Черновик сохранён');
    await a.publish();
    await expect(a.status).toHaveText('Опубликовано');
    await expectGuestV1();
  });

  await test.step('A сохраняет V2, затем B открывает редактор и сохраняет V3', async () => {
    await a.saveDraft(v2);
    await expect(a.status).toHaveText('Черновик сохранён');
    const b = new EditorPage(await context.newPage());
    expect((await b.open())?.headers()['x-draft-revision']).toBe('2');
    await expect(b.title).toHaveValue(v2.title);
    await expect(b.body).toHaveValue(v2.body);
    await b.saveDraft(v3);
    await expect(b.status).toHaveText('Черновик сохранён');
    await expect(b.title).toHaveValue(v3.title);
    await expect(b.body).toHaveValue(v3.body);
    const editor = await publisherApi.readEditor();
    expect(editor.status()).toBe(200);
    expect(editor.headers()['x-draft-revision']).toBe('3');
    await expectGuestV1();
  });

  const writes: string[] = [];
  context.on('request', (request) => {
    if (request.method() === 'POST') writes.push(new URL(request.url()).pathname);
  });
  await test.step('Клик в A без обновления получает отказ; гость по-прежнему видит только V1', async () => {
    await a.page.bringToFront();
    await expect(a.title).toHaveValue(v2.title);
    await expect(a.body).toHaveValue(v2.body);
    const [rejected] = await Promise.all([
      a.page.waitForResponse((response) => response.request().method() === 'POST' && new URL(response.url()).pathname === '/publish'),
      a.publish(),
    ]);
    // Continue to the independent public check even if the old server reported success.
    expect.soft(rejected.status()).toBe(409);
    await expect.soft(a.page.getByRole('alert')).toHaveText('Черновик изменился. Страница не опубликована.');
    await expect.soft(a.status).toHaveCount(0);
    await expectGuestV1();
  });

  await test.step('Автор открывает V3 по ссылке из отказа и только затем публикует её', async () => {
    const editor = await publisherApi.readEditor();
    expect(editor.status()).toBe(200);
    expect(editor.headers()['x-draft-revision']).toBe('3');
    const [freshPage] = await Promise.all([
      context.waitForEvent('page'),
      a.page.getByRole('link', { name: 'Открыть актуальный черновик в новой вкладке', exact: true }).click(),
    ]);
    const fresh = new EditorPage(freshPage);
    await expect(fresh.title).toHaveValue(v3.title);
    await expect(fresh.body).toHaveValue(v3.body);
    await expect(fresh.status).toHaveCount(0);
    expect(writes).toEqual(['/publish']);
    await expectGuestV1();

    await fresh.title.fill('Несохранённый заголовок');
    await fresh.body.fill('Несохранённый текст');
    await fresh.publish();
    await expect(fresh.status).toHaveText('Опубликовано');
    expect(writes).toEqual(['/publish', '/publish']);
    await withVisitor(async (guest) => {
      expect((await guest.openPublic())?.status()).toBe(200);
      await expectContent(guest, v3);
    });
    await expect(fresh.title).toHaveValue(v3.title);
    await expect(fresh.body).toHaveValue(v3.body);
    expect((await publisherApi.readEditor()).headers()['x-draft-revision']).toBe('3');
  });
});
