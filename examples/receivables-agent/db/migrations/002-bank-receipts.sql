-- 은행 거래별 수령액. 한 입금을 여러 청구서에 나눌 때 초과 배정을 막는다.
-- 행이 없는 거래는 이미 배정한 합계를 수령액으로 본다.
CREATE TABLE bank_receipts (
  bank_ref TEXT PRIMARY KEY,
  received_won INTEGER NOT NULL CHECK (received_won > 0)
) STRICT;
