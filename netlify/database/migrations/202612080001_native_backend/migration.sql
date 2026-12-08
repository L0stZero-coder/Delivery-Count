CREATE TABLE IF NOT EXISTS delivery_records (
    collection text NOT NULL,
    record_id text NOT NULL,
    data jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (collection, record_id)
);
CREATE INDEX IF NOT EXISTS delivery_records_data ON delivery_records USING gin (data);
CREATE INDEX IF NOT EXISTS delivery_records_request ON delivery_records (collection, (data->>'request_id')) WHERE data ? 'request_id';
CREATE TABLE IF NOT EXISTS delivery_audit (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    operation text NOT NULL,
    changed_records integer NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
