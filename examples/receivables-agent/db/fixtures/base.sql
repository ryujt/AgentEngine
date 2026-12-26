BEGIN;
INSERT INTO customers VALUES
 ('A','대한상사'),('B','미래유통'),('C','행복식품'),('D','우리산업');

INSERT INTO invoices (id, customer_id, issued_on, due_on, amount_won) VALUES
 ('I-101','A','2026-12-01','2026-12-15',1000000),
 ('I-102','B','2026-12-02','2026-12-18',2000000),
 ('I-103','C','2026-12-03','2026-12-20',3000000),
 ('I-104','D','2026-12-04','2026-12-22',4000000);

INSERT INTO payments VALUES
 ('P-11','B-11','I-101','2026-12-14',900000),
 ('P-22','B-22','I-102','2026-12-17',1800000),
 ('P-33','B-33','I-103','2026-12-19',2700000);

INSERT INTO evidence VALUES
 ('R-11','I-101','return','2026-12-12','반품 100,000원 승인',
  '{"approvedWon":100000,"status":"approved"}'),
 ('C-22','I-102','contract','2026-12-02','분기 1,000개 이상 구매 시 10% 할인',
  '{"minUnits":1000,"actualUnits":null,"rateBps":1000,"validThrough":"2026-12-31"}'),
 ('M-44','I-104','email','2026-12-23','12월 29일에 400만 원 입금하겠습니다.',
  '{"promisedDate":"2026-12-29","promisedWon":4000000}');
COMMIT;
