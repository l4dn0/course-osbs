fixtures/ — Готовый вход; cases/ — случай для варианта 43 и ожидаемые факты.
generate-fixtures.py создаёт их повторно: python3 generate-fixtures.py --output regenerated
demo/ — первый запуск служб Linux. web-starter/ — первый опыт веб-программирования.
Это два разных небольших примера; собственная курсовая объединяет изученное.
check-http.mjs — отправка случая и получение результатов:
node check-http.mjs http://АДРЕС cases/01 report-01
audit-linux.sh — просмотр Linux под root; настройки не меняет.
templates/ — короткая карточка сдачи, API-примеры и протокол.
