import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { detectDelimiter, parseCsv, toCsv } from './csv'
import { columnsOf, CUSTOM_FORMAT_ID, headerKey, mapProblem, roleOf, STATEMENT_FORMATS } from './formats'
import { counterpartyFrom, nameCase, paymentMethodFrom, referenceFrom } from './narration'
import { customLayout, detectLayout, fileText, readStatement, statementTable } from './read'
import { guessDateOrder, readDate, readStatementAmount } from './values'

/* Bank statements (Phase 11), read on the device. The statements here are made up for the tests,
   laid out the ways Indian banks' CSV downloads are: a preamble, a header, rows, totals. */

const TODAY = '2026-12-12'

describe('CSV', () => {
  it('reads quoted cells, doubled quotes, line breaks inside quotes, CRLF and a byte-order mark', () => {
    const text = '﻿Date,Narration,Amount\r\n01/12/2026,"UPI/SWIGGY, Koramangala",450.00\r\n02/12/2026,"He said ""hi""\nthen paid",12\r\n\r\n'
    expect(parseCsv(text)).toEqual([
      { line: 1, cells: ['Date', 'Narration', 'Amount'] },
      { line: 2, cells: ['01/12/2026', 'UPI/SWIGGY, Koramangala', '450.00'] },
      { line: 3, cells: ['02/12/2026', 'He said "hi"\nthen paid', '12'] },
    ])
  })

  it('finds the delimiter a file uses', () => {
    expect(detectDelimiter('a;b;c\n1;2;3\n4;5;6')).toBe(';')
    expect(detectDelimiter('a\tb\tc\n1\t2\t3')).toBe('\t')
    expect(detectDelimiter('Date,Narration,Amount\n01/12/2026,"a;b;c;d;e",4')).toBe(',')
    expect(detectDelimiter('just one column\nanother')).toBe(',')
  })

  it('reads back whatever it writes (property)', () => {
    const cell = fc.string({ unit: fc.constantFrom('a', 'B', '1', ' ', ',', ';', '"', '\n', '\r\n', '₹', '/', '-', '.'), maxLength: 12 })
    const row = fc.array(cell, { minLength: 1, maxLength: 6 }).filter((r) => r.some((c) => c.trim() !== ''))
    fc.assert(
      fc.property(fc.array(row, { minLength: 1, maxLength: 8 }), (rows) => {
        const width = Math.max(...rows.map((r) => r.length))
        const square = rows.map((r) => [...r, ...Array<string>(width - r.length).fill('')])
        expect(parseCsv(toCsv(square), ',').map((r) => r.cells)).toEqual(square)
      }),
      { numRuns: 300 },
    )
  })

  it('reads a file as UTF-8, or Windows-1252 when it isn’t valid UTF-8', async () => {
    expect(await fileText(new Blob(['₹450']))).toBe('₹450')
    expect(await fileText(new Blob([new Uint8Array([0x43, 0x61, 0x66, 0xe9])]))).toBe('Café')
  })
})

describe('dates and amounts', () => {
  it('reads the dates banks write', () => {
    expect(readDate('01/12/2026')).toBe('2026-12-01')
    expect(readDate('1-12-26')).toBe('2026-12-01')
    expect(readDate('01.12.2026')).toBe('2026-12-01')
    expect(readDate('01-Dec-2026')).toBe('2026-12-01')
    expect(readDate('1 December 2026')).toBe('2026-12-01')
    expect(readDate('01 Sept 2026')).toBe('2026-09-01')
    expect(readDate('Dec 1, 2026')).toBe('2026-12-01')
    expect(readDate('2026-12-01')).toBe('2026-12-01')
    expect(readDate('2026/12/01 10:22:31')).toBe('2026-12-01')
    expect(readDate('01/12/2026 10:22 AM')).toBe('2026-12-01')
    expect(readDate('2026-12-01T10:22:00Z')).toBe('2026-12-01')
    expect(readDate('12/31/2026', 'mdy')).toBe('2026-12-31')
  })

  it('refuses what isn’t a real date', () => {
    for (const bad of ['31/02/2026', '32/01/2026', '13/13/2026', 'Opening Balance', '', '01/Dek/2026', '412345678901', '1/2/3']) expect(readDate(bad)).toBeNull()
  })

  it('works out the order of numeric dates from the column', () => {
    expect(guessDateOrder(['05/11/2026', '28/11/2026'])).toBe('dmy')
    expect(guessDateOrder(['11/05/2026', '11/28/2026'])).toBe('mdy')
    expect(guessDateOrder(['05/11/2026', '06/11/2026'])).toBe('dmy')
    expect(guessDateOrder(['2026-11-05', '2026-11-28'])).toBe('ymd')
    expect(guessDateOrder(['01-Dec-2026'])).toBe('dmy')
  })

  it('reads amounts: Indian grouping, ₹ and Rs, signs, brackets, Dr and Cr', () => {
    expect(readStatementAmount('1,23,456.78')).toEqual({ paise: 12_345_678, negative: false, marker: null })
    expect(readStatementAmount('₹ 450')).toEqual({ paise: 45_000, negative: false, marker: null })
    expect(readStatementAmount('Rs. 99.5')).toEqual({ paise: 9_950, negative: false, marker: null })
    expect(readStatementAmount('-1,250.00')).toEqual({ paise: 125_000, negative: true, marker: null })
    expect(readStatementAmount('(300.00)')).toEqual({ paise: 30_000, negative: true, marker: null })
    expect(readStatementAmount('450.00 Dr')).toEqual({ paise: 45_000, negative: false, marker: 'dr' })
    expect(readStatementAmount('CR 5000')).toEqual({ paise: 500_000, negative: false, marker: 'cr' })
    expect(readStatementAmount('12.500')).toEqual({ paise: 1_250, negative: false, marker: null })
    expect(readStatementAmount('INR 1,000.00')).toEqual({ paise: 100_000, negative: false, marker: null })
  })

  it('an empty cell, a dash or zero is no amount; anything else unreadable is refused', () => {
    for (const none of ['', '  ', '-', '0', '0.00', 'NA']) expect(readStatementAmount(none)).toBeNull()
    for (const bad of ['12.345', 'abc', '1,2,3', '12-34', '1.2.3']) expect(readStatementAmount(bad)).toBe('invalid')
  })

  it('amounts are exact paise (property)', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 999_999_999_99 }), (paise) => {
        const rupees = Math.trunc(paise / 100)
        const text = `${rupees.toLocaleString('en-IN')}.${String(paise % 100).padStart(2, '0')}`
        expect(readStatementAmount(text)).toEqual({ paise, negative: false, marker: null })
      }),
    )
  })
})

describe('narrations', () => {
  it('finds who the money went to', () => {
    expect(counterpartyFrom('UPI/DR/412345678901/SWIGGY/YESB/swiggy@ybl/Payment')).toBe('Swiggy')
    expect(counterpartyFrom('UPI-ZOMATO LTD-ZOMATO.PAYU@AXISBANK-UTIB0000100-412345678902-PAYMENT')).toBe('Zomato Ltd')
    expect(counterpartyFrom('UPI/412345678903/Payment from Ph/rahul.sharma@okaxis/AXIS BANK')).toBe('Rahul Sharma')
    expect(counterpartyFrom('NEFT-HDFCN52026121512345-RAHUL SHARMA-HDFC0000123')).toBe('Rahul Sharma')
    expect(counterpartyFrom('IMPS/P2A/234567890123/PRIYA NAIR')).toBe('Priya Nair')
    expect(counterpartyFrom('POS 512345XXXXXX1234 AMAZON PAY IN')).toBe('Amazon Pay In')
    expect(counterpartyFrom('ATM WDL/MG ROAD BANGALORE/1234')).toBe('ATM withdrawal')
    expect(counterpartyFrom('Rent for December')).toBe('Rent for December')
    expect(counterpartyFrom('412345678901')).toBeNull()
    expect(counterpartyFrom(null)).toBeNull()
  })

  it('finds the reference, and how it was paid', () => {
    expect(referenceFrom('UPI/DR/412345678901/SWIGGY')).toBe('412345678901')
    expect(referenceFrom('NEFT-HDFCN52026121512345-RAHUL SHARMA')).toBe('HDFCN52026121512345')
    expect(referenceFrom('POS 512345XXXXXX1234 AMAZON')).toBeNull()
    expect(paymentMethodFrom('UPI/DR/412345678901/SWIGGY')).toBe('upi')
    expect(paymentMethodFrom('POS 512345XXXXXX1234 AMAZON')).toBe('debit_card')
    expect(paymentMethodFrom('NEFT-HDFCN52026121512345')).toBe('net_banking')
    expect(paymentMethodFrom('Cash')).toBeNull()
  })

  it('ALL CAPS becomes Title Case, anything else stays', () => {
    expect(nameCase('RAHUL SHARMA')).toBe('Rahul Sharma')
    expect(nameCase("NATURE'S BASKET")).toBe("Nature's Basket")
    expect(nameCase('McDonald’s')).toBe('McDonald’s')
  })
})

describe('formats', () => {
  it('knows the column names banks use', () => {
    expect(headerKey('Withdrawal Amount (INR )')).toBe('withdrawal amount')
    expect(roleOf('Chq./Ref.No.')).toBe('reference')
    expect(roleOf('Value Dt')).toBe('valueDate')
    expect(roleOf('Dr / Cr')).toBe('type')
    expect(roleOf('Closing Balance')).toBe('balance')
    expect(roleOf('Sl. No.')).toBeNull()
  })

  it('recognises the three layouts from their headers', () => {
    const detect = (h: string[]) => STATEMENT_FORMATS.map((f) => [f.id, f.detect(h)] as const).find(([, m]) => m)
    expect(detect(['Date', 'Narration', 'Chq./Ref.No.', 'Value Dt', 'Withdrawal Amt.', 'Deposit Amt.', 'Closing Balance'])).toEqual([
      'split_columns',
      { date: 0, description: 1, counterparty: null, reference: 2, amount: { kind: 'split', debit: 4, credit: 5 } },
    ])
    expect(detect(['Sl. No.', 'Transaction Date', 'Value Date', 'Description', 'Chq / Ref No.', 'Amount', 'Dr / Cr', 'Balance'])?.[0]).toBe('amount_with_type')
    expect(detect(['Posting Date', 'Details', 'Amount'])?.[1]).toEqual({ date: 0, description: 1, counterparty: null, reference: null, amount: { kind: 'signed', amount: 2, negative: 'debit' } })
    expect(detect(['When', 'What', 'How much'])).toBeUndefined()
  })

  it('a value date stands in only when there’s no transaction date', () => {
    expect(columnsOf(['Value Date', 'Txn Date', 'Debit', 'Credit']).date).toBe(1)
    expect(STATEMENT_FORMATS[0]!.detect(['Value Date', 'Remarks', 'Debit', 'Credit'])?.date).toBe(0)
  })

  it('columns matched by hand must each be used once', () => {
    const map = { date: 0, description: 1, counterparty: null, reference: null, amount: { kind: 'split' as const, debit: 2, credit: 2 } }
    expect(mapProblem(map, 4)).toBe('Use each column for one thing only.')
    expect(mapProblem({ ...map, amount: { kind: 'split', debit: 2, credit: 5 } }, 4)).toBe('Pick a column for each of these.')
    expect(mapProblem({ ...map, amount: { kind: 'split', debit: 2, credit: 3 } }, 4)).toBeNull()
  })
})

/** A statement with separate money-out and money-in columns, after the bank's preamble. */
const SPLIT = [
  'Example Bank Ltd',
  'Account Statement for A/c XXXXXXXX1234',
  'Statement From : 01/11/2026 To : 30/11/2026',
  '',
  'Date,Narration,Chq./Ref.No.,Value Dt,Withdrawal Amt.,Deposit Amt.,Closing Balance',
  '01/11/2026,OPENING BALANCE,,01/11/2026,,,"50,000.00"',
  '03/11/2026,UPI/DR/412345678901/SWIGGY/YESB/swiggy@ybl/Payment,0000412345678901,03/11/2026,450.00,,"49,550.00"',
  '05/11/2026,NEFT-HDFCN52026110512345-ACME TECHNOLOGIES PVT LTD-SALARY,HDFCN52026110512345,05/11/2026,,"85,000.00","1,34,550.00"',
  '18/11/2026,POS 512345XXXXXX1234 DMART AVENUE,000000000000,18/11/2026,"2,315.60",,"1,32,234.40"',
  '22/11/2026,UPI/DR/412345678911/RAHUL SHARMA/HDFC/rahul@okhdfc/Goa dinner,412345678911,22/11/2026,"3,000.00",,"1,29,234.40"',
  '31/11/2026,BAD DATE ROW,,,100.00,,',
  '25/11/2026,MYSTERY,,25/11/2026,abc,,',
  ',,,,,,',
  'Total,,,,"5,765.60","85,000.00",',
  '*** End of Statement ***',
].join('\r\n')

describe('reading a statement', () => {
  it('finds the header under the preamble and reads every transaction', () => {
    const { layout, read } = readStatement(SPLIT, TODAY)
    expect(layout).toMatchObject({ headerIndex: 3, formatId: 'split_columns', dateOrder: 'dmy' })
    expect(read!.rows).toEqual([
      { line: 7, date: '2026-11-03', direction: 'debit', amountPaise: 45_000, description: 'UPI/DR/412345678901/SWIGGY/YESB/swiggy@ybl/Payment', counterparty: 'Swiggy', reference: '0000412345678901' },
      {
        line: 8,
        date: '2026-11-05',
        direction: 'credit',
        amountPaise: 8_500_000,
        description: 'NEFT-HDFCN52026110512345-ACME TECHNOLOGIES PVT LTD-SALARY',
        counterparty: 'Acme Technologies Pvt Ltd',
        reference: 'HDFCN52026110512345',
      },
      // A reference of zeros can't tell payments apart: none.
      { line: 9, date: '2026-11-18', direction: 'debit', amountPaise: 231_560, description: 'POS 512345XXXXXX1234 DMART AVENUE', counterparty: 'Dmart Avenue', reference: null },
      {
        line: 10,
        date: '2026-11-22',
        direction: 'debit',
        amountPaise: 300_000,
        description: 'UPI/DR/412345678911/RAHUL SHARMA/HDFC/rahul@okhdfc/Goa dinner',
        counterparty: 'Rahul Sharma',
        reference: '412345678911',
      },
    ])
    // Rows that look like transactions but can't be read are listed, never guessed at.
    expect(read!.problems).toEqual([
      { line: 11, message: 'The date “31/11/2026” isn’t one Pocky can read.' },
      { line: 12, message: 'The money-out amount “abc” isn’t one Pocky can read.' },
    ])
    // The opening balance, the blank row, the total and the end line aren't transactions.
    expect(read!.passedOver).toBe(3)
  })

  it('reads one amount column with Dr or Cr beside it', () => {
    const text = 'Sl. No.,Transaction Date,Value Date,Description,Chq / Ref No.,Amount,Dr / Cr,Balance\n1,02-12-2026,02-12-2026,UPI-BLUE TOKAI-412345678921,412345678921,280.00,DR,1000\n2,03-12-2026,03-12-2026,IMPS/P2A/234567890123/PRIYA NAIR,,"1,500.00",CR,2500\n3,04-12-2026,04-12-2026,Something,,10.00,?,2490'
    const { layout, read } = readStatement(text, TODAY)
    expect(layout?.formatId).toBe('amount_with_type')
    expect(read!.rows.map((r) => [r.date, r.direction, r.amountPaise, r.counterparty, r.reference])).toEqual([
      ['2026-12-02', 'debit', 28_000, 'Blue Tokai', '412345678921'],
      ['2026-12-03', 'credit', 150_000, 'Priya Nair', '234567890123'],
    ])
    expect(read!.problems).toEqual([{ line: 4, message: '“?” doesn’t say whether the money went out or came in.' }])
  })

  it('reads a signed amount column; a date after today is refused', () => {
    const text = 'Posting Date,Details,Amount\n2026-12-01,Rent for December,-25000\n2026-12-02,Refund from Myntra,1299.00\n2026-12-20,Future thing,-10'
    const { layout, read } = readStatement(text, TODAY)
    expect(layout).toMatchObject({ formatId: 'signed_amount', dateOrder: 'ymd' })
    expect(read!.rows.map((r) => [r.direction, r.amountPaise, r.counterparty])).toEqual([
      ['debit', 2_500_000, 'Rent for December'],
      ['credit', 129_900, 'Refund from Myntra'],
    ])
    expect(read!.problems).toEqual([{ line: 4, message: 'The date is in the future. Check the order of day and month.' }])
  })

  it('a statement nobody recognises is read by columns matched by hand', () => {
    const text = 'When,What,Out,In\n11/03/2026,Groceries,450,\n11/04/2026,Pocket money,,500'
    const table = statementTable(text)
    expect(detectLayout(table)).toBeNull()
    const layout = customLayout(table, 0, { date: 0, description: 1, counterparty: null, reference: null, amount: { kind: 'split', debit: 2, credit: 3 } }, 'mdy')
    expect(layout.formatId).toBe(CUSTOM_FORMAT_ID)
    const { read } = readStatement(text, TODAY, layout)
    expect(read!.rows.map((r) => [r.date, r.direction, r.amountPaise])).toEqual([
      ['2026-11-03', 'debit', 45_000],
      ['2026-11-04', 'credit', 50_000],
    ])
  })
})
