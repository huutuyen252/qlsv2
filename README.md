

## Run Locally

**Prerequisites:** Node.js và PostgreSQL đang chạy.


1. Install dependencies:
   `npm install`
2. Create `.env` from [.env.example](.env.example), then set the PostgreSQL values:
   ```env
   SQL_HOST=localhost
   SQL_DB_NAME=qlsv_db
   SQL_USER=postgres
   SQL_PASSWORD=postgres
   ```
3. Create the database and apply the schema with your PostgreSQL tools, then run the app:
   `npm run dev`

If PostgreSQL is not running or the values in `.env` are incorrect, the server exits with a database connection error instead of starting with broken API routes.
