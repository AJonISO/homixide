'use strict';
const nb = require('../services/notebooks');
const materials = require('../services/materials');
const { jsonBody } = require('../http/core');
const { t, validate } = require('../http/validate');
const { requireUser, created } = require('../app');

const MAX_PAGE = 500000; // characters

module.exports = (r) => {
  r.get('/api/v1/notebooks', requireUser, (ctx) => nb.overview(ctx.user.id));
  r.post('/api/v1/notebooks', requireUser, async (ctx) => {
    const b = validate({ title: t.string({ required: true, max: 120, label: 'Notebook title' }), folderId: t.int({ min: 1 }), courseId: t.int({ min: 1 }) }, await jsonBody(ctx));
    return created(nb.createNotebook(ctx.user.id, b));
  });
  r.get('/api/v1/notebooks/:id', requireUser, (ctx) => nb.getNotebook(ctx.user.id, ctx.params.id));
  r.patch('/api/v1/notebooks/:id', requireUser, async (ctx) => {
    const b = validate({ title: t.string({ min: 1, max: 120, label: 'Notebook title' }), folderId: t.int({ min: 1, nullable: true }), courseId: t.int({ min: 1, nullable: true }) }, await jsonBody(ctx), { partial: true });
    return nb.updateNotebook(ctx.user.id, ctx.params.id, b);
  });
  r.delete('/api/v1/notebooks/:id', requireUser, (ctx) => { nb.deleteNotebook(ctx.user.id, ctx.params.id); return { deleted: true }; });

  r.post('/api/v1/notebook-folders', requireUser, async (ctx) => {
    const { name } = validate({ name: t.string({ required: true, max: 80, label: 'Folder name' }) }, await jsonBody(ctx));
    return created(nb.createFolder(ctx.user.id, name));
  });
  r.patch('/api/v1/notebook-folders/:id', requireUser, async (ctx) => {
    const { name } = validate({ name: t.string({ required: true, max: 80, label: 'Folder name' }) }, await jsonBody(ctx));
    return nb.renameFolder(ctx.user.id, ctx.params.id, name);
  });
  r.delete('/api/v1/notebook-folders/:id', requireUser, (ctx) => { nb.deleteFolder(ctx.user.id, ctx.params.id); return { deleted: true }; });

  r.post('/api/v1/notebooks/:id/pages', requireUser, async (ctx) => {
    const { title } = validate({ title: t.string({ max: 200 }) }, await jsonBody(ctx));
    return created(nb.createPage(ctx.user.id, ctx.params.id, title));
  });
  r.get('/api/v1/pages/:id', requireUser, (ctx) => nb.getPage(ctx.user.id, ctx.params.id));
  r.put('/api/v1/pages/:id', requireUser, async (ctx) => {
    const b = validate({
      title: t.string({ min: 1, max: 200, label: 'Page title' }), content: t.string({ max: MAX_PAGE, trim: false, label: 'Page' }),
      topicId: t.int({ min: 1, nullable: true }), baseVersion: t.int({ min: 1 }),
    }, await jsonBody(ctx), { partial: true });
    return nb.savePage(ctx.user.id, ctx.params.id, b);
  });
  r.delete('/api/v1/pages/:id', requireUser, (ctx) => { nb.deletePage(ctx.user.id, ctx.params.id); return { deleted: true }; });
  r.post('/api/v1/pages/:id/restore', requireUser, (ctx) => nb.restorePage(ctx.user.id, ctx.params.id));
  r.get('/api/v1/pages/:id/versions', requireUser, (ctx) => nb.versions(ctx.user.id, ctx.params.id));
  r.get('/api/v1/pages/:id/versions/:versionId', requireUser, (ctx) => nb.versionContent(ctx.user.id, ctx.params.id, ctx.params.versionId));
  r.post('/api/v1/pages/:id/materials', requireUser, async (ctx) => {
    const { materialId } = validate({ materialId: t.int({ required: true, min: 1 }) }, await jsonBody(ctx));
    return nb.attachMaterial(ctx.user.id, ctx.params.id, materialId, materials);
  });
  r.delete('/api/v1/pages/:id/materials/:materialId', requireUser, (ctx) => nb.detachMaterial(ctx.user.id, ctx.params.id, ctx.params.materialId));
};
