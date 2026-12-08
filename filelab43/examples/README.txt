Основной вход: ../public/example.json или ../../fixtures/43/spans.json.
valid-reordered.json: допустимые переставленные записи; root duration=8,selfTime=4;
child duration=selfTime=4; zero duration=selfTime=0.
invalid-cycle.json: failed, error.code=cycle.
invalid-outside-parent.json: failed, error.code=outside_parent.
Отправлять по одному файлу с params={} через веб-страницу или POST /api/jobs.
