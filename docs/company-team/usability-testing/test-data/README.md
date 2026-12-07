# Usability test files

All addresses use the reserved `example.com` domain. They are made up and cannot receive email.

| File | Used in | Contents | Expected result (checked against the real import reader on 2026-12-07) |
|---|---|---|---|
| `customers-clean.csv` | A5 (first file) | 10 people: Email, First name, Last name | Columns suggested automatically; 10 added |
| `customers-messy.csv` | A5 (second file) | 7 rows: unusual column names ("Customer email", "Given name", "Surname"), spaces and capitals in an address, a repeated address, an invalid address, a missing address, an address already in the clean file, an accented name, a comma inside a quoted name | Columns suggested automatically (email, first, last); 3 added (Maria, Zoë, Liam), 1 already there (Anna), 1 repeated, 2 skipped with plain reasons |
| `market-signups.xlsx` | E2 | 5 people in an Excel sheet | 5 added |
