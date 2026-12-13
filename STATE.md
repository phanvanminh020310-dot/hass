# STATE.md

## Hiện trạng
- Khởi tạo repo: AGENTS.md, TASKS.md, STATE.md, DECISIONS.md đã đặt ở gốc repo (13/12/2026).
- Chưa có code. Task kế tiếp: M0-T01 (scaffold monorepo pnpm+Turbo, `pnpm verify` xanh trên repo trống).

## Task vừa xong
- (chưa có)

## Task kế tiếp
- M0-T01

## Câu hỏi cho người
- (chưa có)

## Kế hoạch M0-T01
- Scaffold pnpm workspace + Turborepo: apps/web, apps/api, packages/{core,db,meta,ui,testkit}.
- TS strict base (noUncheckedIndexedAccess), ESLint flat, Prettier, Vitest.
- Scripts gốc: verify (typecheck+lint+test+build), test:e2e, db:migrate, db:seed:dev, dev.
- Mỗi package có build/typecheck/test/lint tối thiểu chạy thật; test smoke cho core.
- M0-T01 DONE: pnpm verify xanh, 28/28 tasks (typecheck+lint+test+build). Checklist §8: ĐẠT.
