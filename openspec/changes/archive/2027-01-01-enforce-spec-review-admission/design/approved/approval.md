# Direction approved

Варианты, показанные владельцу 2026-12-30:

- A — «Ревью в чате»: `.tmp/answers/design-demos/a-chat.html`, снимок `proto-a-pass.png`.
- B — «Допуск в панели OpenSpec»: `.tmp/answers/design-demos/b-panel.html`, снимок `proto-b-pass.png`.
- C — «Полоса допуска и проверенный план»: `.tmp/answers/design-demos/c-gate-bar.html`, снимок `proto-c-pass.png`.
- D — «Жизненный цикл спеки внизу чата»: `.tmp/answers/design-demos/d-lifecycle.html`, снимки
  `proto-d-{entry,running,findings,pass,unavailable,draft}.png`.
- E — «OpenSpec life line»: `.tmp/answers/design-demos/e-lifeline.html`, снимки
  `proto-e-{explore,planning,reviewing,findings,ready,applying,complete,unavailable,draft}.png`
  и `proto-e-ready-1080.png`.

Обратная связь владельца перед выбором E (дословно):

> А мы можем добавить автоматом в чат жизненный цикл спеки? Было круто как в варианте С видеть в
> чате текущую фазу и состояние спеки. Наверное лучше снизу чата над таймлайном.

> То есть есть как только мы начинаем работать по spec flow (ты сама так решила или пользователь
> начал сессию с openspec-explore) то появляется как бы жизненная линия OpenSpec по ключевым фазам -
> это очень красиво и наглядно. И пользователю понятно что происходит и что дальше делать. Не все же
> с OpenSpec работали. Но задизаймне мне и покажи как это будет выглядеть.

Утверждение владельца (дословно): **«Да, вариант E»**.

Approved reference: `openspec/changes/enforce-spec-review-admission/design/approved/index.html`
(копия `e-lifeline.html`, inline CSS/JS без внешних ресурсов), captures рядом в `design/approved/`.
Верхняя полоса C отклонена; постоянная линия фаз «Разбор → План → Ревью → Реализация → Проверка →
Готово» закрепляется внизу чата над композером и строкой таймлайна, появляется при входе в spec
flow (Explore или Propose) и использует тот же Host-допуск, что панель OpenSpec и Apply.

## Official stage names and separate PRs — owner instruction

Владелец позднее потребовал использовать официальные названия стадий OpenSpec и открывать PR
после Propose так же, как после Apply (дословно):

> Я бы не изобретал новые формулировки а пользовался уже существующими официальными понятиями
> OpenSpec Explore Propose Review Apply Verify Complete Archive. Еще хочу чтобы после Propose
> теперь тоже делался PR как после Apply

На уточняющий вопрос о форме PR после Propose владелец выбрал:

> **Отдельный PR на Propose и отдельный на Apply**

Это утверждённое изменение номенклатуры и процесса относительно исходной E-ссылки: визуальная
структура, расположение и взаимодействия остаются утверждёнными E; семь фаз
**Explore → Propose → Review → Apply → Verify → Complete → Archive**, plan-PR после Propose и
успешного Review с последующим человеческим merge до Apply, отдельный implementation-PR после
Apply и человеческий merge до Archive. Variants A–E не пересматривались, потому что владелец явно
зафиксировал эти названия и разделение PR.
