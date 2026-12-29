import React, { useState, useMemo, useRef } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { createWorker } from 'tesseract.js';
import {
  Upload,
  FileSpreadsheet,
  Filter,
  CheckCircle2,
  BarChart3,
  Download,
  FileText,
  Layers,
  TrendingUp,
  Wallet,
  AlertCircle,
} from 'lucide-react';

// Set Vite-compatible PDF.js worker
pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

// Generic dummy sample data shown before any PDF is uploaded
const SAMPLE_DATA = [
  { id: 1, postDate: '02-04-2025', valueDate: '02-04-2025', description: 'DEP TFR UPI/CR/100001/CLIENT A/SAMPLE/UPI', ref: '', amount: 25000.00, balance: '1,25,000.00CR', category: 'Non-Sweep Credit', page: 1 },
  { id: 2, postDate: '10-04-2025', valueDate: '10-04-2025', description: 'SWEEP TRF CREDT AUTO SWEEP DEPOSIT TRANSFER', ref: 'SWP001', amount: 50000.00, balance: '1,75,000.00CR', category: 'Sweep Credit', page: 2 },
  { id: 3, postDate: '05-05-2025', valueDate: '05-05-2025', description: 'DEP TFR IMPS/200002/CONSULTING PAYMENT', ref: '', amount: 15000.00, balance: '1,90,000.00CR', category: 'Non-Sweep Credit', page: 3 },
  { id: 4, postDate: '18-05-2025', valueDate: '18-05-2025', description: 'SWEEP TRF CREDT AUTO SWEEP DEPOSIT TRANSFER', ref: 'SWP002', amount: 40000.00, balance: '2,30,000.00CR', category: 'Sweep Credit', page: 4 },
  { id: 5, postDate: '04-06-2025', valueDate: '04-06-2025', description: 'DEP TFR UPI/CR/300003/CLIENT B/SAMPLE/UPI', ref: '', amount: 12000.00, balance: '2,42,000.00CR', category: 'Non-Sweep Credit', page: 5 },
  { id: 6, postDate: '20-06-2025', valueDate: '20-06-2025', description: 'INTEREST CREDIT SAVINGS ACCOUNT', ref: '', amount: 850.00, balance: '2,42,850.00CR', category: 'Non-Sweep Credit', page: 6 },
];

const MONTH_NAMES = {
  '01': 'January', '02': 'February', '03': 'March', '04': 'April',
  '05': 'May', '06': 'June', '07': 'July', '08': 'August',
  '09': 'September', '10': 'October', '11': 'November', '12': 'December',
};

const formatINR = (num) =>
  '₹' + Number(num).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const getMonthKey = (dateStr) => {
  const parts = dateStr.split('-');
  return parts.length === 3 ? `${parts[1]}-${parts[2]}` : 'Unknown';
};

const getMonthLabel = (key) => {
  const [mm, yyyy] = key.split('-');
  return `${MONTH_NAMES[mm] || mm} ${yyyy}`;
};

const parseAmount = (str) => {
  if (!str) return 0;
  const cleaned = str.replace(/,/g, '').replace(/(CR|DR)$/i, '').trim();
  const val = parseFloat(cleaned);
  return Number.isNaN(val) ? 0 : val;
};

// Reconstruct visual lines from pdfjs text items using Y coordinate grouping
const extractLinesFromPage = (items) => {
  const lineMap = new Map();
  for (const item of items) {
    if (!item.str || !item.str.trim()) continue;
    const y = Math.round(item.transform[5] / 5) * 5;
    const x = item.transform[4];
    if (!lineMap.has(y)) lineMap.set(y, []);
    lineMap.get(y).push({ x, str: item.str.trim() });
  }
  const sortedYs = Array.from(lineMap.keys()).sort((a, b) => b - a);
  return sortedYs.map((y) => {
    const parts = lineMap.get(y).sort((a, b) => a.x - b.x);
    return parts.map((p) => p.str).join(' ').replace(/\s+/g, ' ').trim();
  });
};

// Render a PDF page to an offscreen canvas and extract lines via Tesseract OCR
const extractLinesViaOCR = async (page, worker) => {
  const viewport = page.getViewport({ scale: 2.0 });
  const canvas = document.createElement('canvas');
  canvas.width = viewport.width;
  canvas.height = viewport.height;
  const ctx = canvas.getContext('2d');
  await page.render({ canvasContext: ctx, viewport }).promise;

  const { data } = await worker.recognize(canvas);
  canvas.width = 0;
  canvas.height = 0;

  return (data.text || '')
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
};

// Flexible parser supporting multiple bank date formats (DD-MM-YYYY, DD/MM/YYYY, DD Mon YYYY)
const parseCreditsFromLines = (lines, pageNum, startId) => {
  const results = [];
  let id = startId;

  if (pageNum === 1) {
    console.log('=== PAGE 1 EXTRACTED LINES ===', lines.slice(0, 30));
  }

  const datePattern = /^(\d{2}[-\/]\d{2}[-\/]\d{4}|\d{2}\s+[A-Za-z]{3}\s+\d{4})(?:\s+(\d{2}[-\/]\d{2}[-\/]\d{4}|\d{2}\s+[A-Za-z]{3}\s+\d{4}))?\s+(.*)$/;
  const trailingBalanceRegex = /(\d[\d,]*\.\d{2}\s*(?:CR|DR))$/i;
  const amountRegex = /(\d[\d,]*\.\d{2})/g;

  let currentBlock = null;

  const flushBlock = (block) => {
    if (!block) return;
    const text = block.text.replace(/\s+/g, ' ').trim();
    const upper = text.toUpperCase();

    const isExplicitCredit =
      upper.includes('SWEEP TRF CREDT') ||
      upper.includes('SWEEP DEPOSIT') ||
      upper.includes('SWEEP TRF CR') ||
      upper.includes('DEP TFR') ||
      upper.includes('UPI/CR/') ||
      upper.includes('CASH DEPOSIT') ||
      upper.includes('CSH DEP') ||
      upper.includes('INTEREST CREDIT') ||
      upper.includes('CR/');

    const isExplicitDebit =
      upper.includes('WDL TFR') ||
      upper.includes('UPI/DR/') ||
      upper.includes('SWEEP TRF DEBIT') ||
      upper.includes('ATM WDL');

    if (isExplicitDebit && !isExplicitCredit) return;
    if (!isExplicitCredit) return;

    const balMatch = text.match(trailingBalanceRegex);
    const balance = balMatch ? balMatch[1].replace(/\s+/g, '').toUpperCase() : '';
    const withoutBal = balMatch ? text.slice(0, balMatch.index).trim() : text;

    const allAmounts = Array.from(withoutBal.matchAll(amountRegex));
    if (allAmounts.length === 0) return;

    const lastAmtMatch = allAmounts[allAmounts.length - 1];
    const amount = parseAmount(lastAmtMatch[1]);
    if (amount <= 0) return;

    const description = withoutBal.slice(0, lastAmtMatch.index).trim();
    const category = upper.includes('SWEEP') ? 'Sweep Credit' : 'Non-Sweep Credit';

    results.push({
      id: id++,
      postDate: block.postDate,
      valueDate: block.valueDate,
      description,
      ref: '',
      amount,
      balance,
      category,
      page: pageNum,
    });
  };

  for (const line of lines) {
    const match = line.match(datePattern);
    if (match) {
      flushBlock(currentBlock);
      currentBlock = {
        postDate: match[1].replace(/\//g, '-'),
        valueDate: (match[2] || match[1]).replace(/\//g, '-'),
        text: match[3],
      };
    } else if (currentBlock) {
      const u = line.toUpperCase();
      if (u.startsWith('PAGE ') || u.startsWith('POST DATE') || u.includes('STATEMENT OF ACCOUNT')) {
        flushBlock(currentBlock);
        currentBlock = null;
      } else {
        currentBlock.text += ' ' + line;
      }
    }
  }
  flushBlock(currentBlock);

  return { results, nextId: id };
};

export default function App() {
  const [transactions, setTransactions] = useState(SAMPLE_DATA);
  const [activeTab, setActiveTab] = useState('Summary');
  const [selectedMonth, setSelectedMonth] = useState('ALL');
  const [fileName, setFileName] = useState('Sample Statement (Demo)');
  const [uploadStatus, setUploadStatus] = useState(null);
  const [uploadProgress, setUploadProgress] = useState(0);
  const fileInputRef = useRef(null);

  const availableMonths = useMemo(() => {
    const keys = Array.from(new Set(transactions.map((t) => getMonthKey(t.postDate))));
    return keys.sort((a, b) => {
      const [am, ay] = a.split('-').map(Number);
      const [bm, by] = b.split('-').map(Number);
      return ay !== by ? ay - by : am - bm;
    });
  }, [transactions]);

  const filteredData = useMemo(() => {
    if (selectedMonth === 'ALL') return transactions;
    return transactions.filter((t) => getMonthKey(t.postDate) === selectedMonth);
  }, [transactions, selectedMonth]);

  const sweepCredits = useMemo(() => filteredData.filter((t) => t.category === 'Sweep Credit'), [filteredData]);
  const nonSweepCredits = useMemo(() => filteredData.filter((t) => t.category === 'Non-Sweep Credit'), [filteredData]);

  const stats = useMemo(() => {
    const totalAmount = filteredData.reduce((s, t) => s + t.amount, 0);
    const sweepAmount = sweepCredits.reduce((s, t) => s + t.amount, 0);
    const nonSweepAmount = nonSweepCredits.reduce((s, t) => s + t.amount, 0);
    return {
      totalCount: filteredData.length,
      totalAmount,
      sweepCount: sweepCredits.length,
      sweepAmount,
      sweepPct: totalAmount > 0 ? (sweepAmount / totalAmount) * 100 : 0,
      nonSweepCount: nonSweepCredits.length,
      nonSweepAmount,
      nonSweepPct: totalAmount > 0 ? (nonSweepAmount / totalAmount) * 100 : 0,
    };
  }, [filteredData, sweepCredits, nonSweepCredits]);

  const handleFileUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setFileName(file.name);
    setSelectedMonth('ALL');
    setUploadProgress(5);
    setUploadStatus({ type: 'uploading', msg: `Reading ${file.name}...` });

    let ocrWorker = null;

    try {
      const arrayBuffer = await file.arrayBuffer();
      const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
      const totalPages = pdf.numPages;

      let allParsed = [];
      let nextId = 1;
      let usedOCR = false;

      for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
        const page = await pdf.getPage(pageNum);
        const textContent = await page.getTextContent();
        let lines = extractLinesFromPage(textContent.items);

        // If no selectable text found, fallback to Tesseract OCR for scanned PDFs
        if (lines.length === 0) {
          usedOCR = true;
          if (!ocrWorker) {
            setUploadStatus({
              type: 'uploading',
              msg: `Scanned PDF detected. Initializing OCR engine...`,
            });
            ocrWorker = await createWorker('eng');
          }
          setUploadStatus({
            type: 'uploading',
            msg: `OCR scanning page ${pageNum} of ${totalPages}... (${allParsed.length} credits found)`,
          });
          lines = await extractLinesViaOCR(page, ocrWorker);
        }

        const { results, nextId: updatedId } = parseCreditsFromLines(lines, pageNum, nextId);
        allParsed = allParsed.concat(results);
        nextId = updatedId;

        setUploadProgress(Math.round((pageNum / totalPages) * 100));
        if (!usedOCR) {
          setUploadStatus({
            type: 'uploading',
            msg: `Parsing page ${pageNum} of ${totalPages}... (${allParsed.length} credits found)`,
          });
        }
      }

      if (allParsed.length === 0) {
        setTransactions([]);
        setUploadStatus({
          type: 'error',
          msg: `No credit transactions detected in ${file.name}. Open DevTools (F12 → Console) to check extracted lines.`,
        });
      } else {
        setTransactions(allParsed);
        setActiveTab('Summary');
        setUploadStatus({
          type: 'success',
          msg: `Parsed ${file.name}${usedOCR ? ' (via OCR)' : ''}: ${allParsed.length} credit transactions found across ${totalPages} pages.`,
        });
      }
    } catch (err) {
      console.error(err);
      setUploadStatus({
        type: 'error',
        msg: `Failed to parse ${file.name}: ${err.message || 'Unknown error'}`,
      });
    } finally {
      if (ocrWorker) {
        await ocrWorker.terminate();
      }
    }
  };

  const exportCSV = () => {
    let rows = [];
    if (activeTab === 'Summary') {
      rows = [
        ['Category', 'Transaction Count', 'Total Amount (INR)', '% of Total Credit', 'Notes'],
        ['Sweep Credits', stats.sweepCount, stats.sweepAmount.toFixed(2), `${stats.sweepPct.toFixed(1)}%`, 'SWEEP TRF CREDT entries'],
        ['Non-Sweep Credits', stats.nonSweepCount, stats.nonSweepAmount.toFixed(2), `${stats.nonSweepPct.toFixed(1)}%`, 'UPI, IMPS, Cash Deposit, Interest'],
        ['Total Credits', stats.totalCount, stats.totalAmount.toFixed(2), '100.0%', 'All credit entries'],
      ];
    } else {
      const list = activeTab === 'Sweep Credits' ? sweepCredits : activeTab === 'Non-Sweep Credits' ? nonSweepCredits : filteredData;
      rows = [
        ['Post Date', 'Value Date', 'Description', 'Cheque No/Ref', 'Credit (INR)', 'Balance', 'Category', 'Page'],
        ...list.map((t) => [t.postDate, t.valueDate, `"${t.description.replace(/"/g, '""')}"`, t.ref, t.amount.toFixed(2), t.balance, t.category, t.page]),
      ];
    }
    const blob = new Blob([rows.map((r) => r.join(',')).join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeTab.toLowerCase().replace(/\s+/g, '_')}_${selectedMonth}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const currentList = activeTab === 'Sweep Credits' ? sweepCredits : activeTab === 'Non-Sweep Credits' ? nonSweepCredits : filteredData;
  const maxBar = Math.max(stats.sweepAmount, stats.nonSweepAmount, 1);

  const styles = {
    page: { fontFamily: 'Inter, system-ui, -apple-system, sans-serif', background: '#f4f6f9', minHeight: '100vh', color: '#1e293b', padding: '24px' },
    container: { maxWidth: '1200px', margin: '0 auto' },
    header: { display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '16px', marginBottom: '20px', background: '#1F3864', color: '#fff', padding: '20px 24px', borderRadius: '12px' },
    card: { background: '#fff', borderRadius: '12px', border: '1px solid #e2e8f0', padding: '20px', marginBottom: '20px' },
    uploadBox: { border: '2px dashed #94a3b8', borderRadius: '10px', padding: '18px', textAlign: 'center', cursor: 'pointer', background: '#f8fafc' },
    btnExport: { background: '#166534', color: '#fff', border: 'none', borderRadius: '8px', padding: '9px 14px', fontWeight: 600, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '6px' },
    kpiGrid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '16px', marginBottom: '20px' },
    kpiCard: (bg, border) => ({ background: bg, border: `1px solid ${border}`, borderRadius: '10px', padding: '16px' }),
    tabsBar: { display: 'flex', flexWrap: 'wrap', gap: '4px', borderBottom: '2px solid #cbd5e1' },
    tabBtn: (active) => ({ padding: '10px 18px', border: '1px solid #cbd5e1', borderBottom: active ? '2px solid #fff' : '1px solid #cbd5e1', borderRadius: '8px 8px 0 0', background: active ? '#fff' : '#e2e8f0', color: active ? '#1F3864' : '#475569', fontWeight: active ? 700 : 500, cursor: 'pointer', marginBottom: '-2px' }),
    tableWrap: { overflowX: 'auto', border: '1px solid #cbd5e1', borderTop: 'none', borderRadius: '0 0 8px 8px', background: '#fff' },
    table: { width: '100%', borderCollapse: 'collapse', fontSize: '13px' },
    colHeader: { background: '#e2e8f0', color: '#475569', fontWeight: 700, textAlign: 'center', border: '1px solid #cbd5e1', padding: '5px 8px', fontSize: '12px' },
    rowNum: { background: '#e2e8f0', color: '#475569', fontWeight: 600, textAlign: 'center', border: '1px solid #cbd5e1', padding: '8px', width: '40px', fontSize: '12px' },
    th: { background: '#1F3864', color: '#fff', fontWeight: 600, padding: '10px 12px', border: '1px solid #cbd5e1', textAlign: 'left', whiteSpace: 'nowrap' },
    td: { padding: '9px 12px', border: '1px solid #cbd5e1', verticalAlign: 'middle' },
  };

  return (
    <div style={styles.page}>
      <div style={styles.container}>
        <div style={styles.header}>
          <div>
            <h1 style={{ margin: 0, fontSize: '22px', display: 'flex', alignItems: 'center', gap: '10px' }}>
              <FileSpreadsheet size={26} /> Bank Statement Credit Analyzer
            </h1>
            <p style={{ margin: '4px 0 0', fontSize: '13px', opacity: 0.9 }}>
              Active File: <strong>{fileName}</strong>
            </p>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '13px', background: 'rgba(255,255,255,0.12)', padding: '6px 12px', borderRadius: '8px' }}>
              <Filter size={16} /> Month:
              <select
                value={selectedMonth}
                onChange={(e) => setSelectedMonth(e.target.value)}
                style={{ border: 'none', borderRadius: '5px', padding: '4px 8px', fontWeight: 600, color: '#1F3864', cursor: 'pointer' }}
              >
                <option value="ALL">All Months</option>
                {availableMonths.map((m) => <option key={m} value={m}>{getMonthLabel(m)}</option>)}
              </select>
            </label>
            <button onClick={exportCSV} style={styles.btnExport}>
              <Download size={16} /> Export CSV
            </button>
          </div>
        </div>

        <div style={styles.card}>
          <div style={styles.uploadBox} onClick={() => fileInputRef.current?.click()}>
            <input ref={fileInputRef} type="file" accept="application/pdf" onChange={handleFileUpload} style={{ display: 'none' }} />
            <Upload size={28} color="#2F5597" style={{ marginBottom: '6px' }} />
            <div style={{ fontWeight: 600, fontSize: '15px', color: '#1F3864' }}>
              Upload Bank Statement PDF (Text + Scanned OCR Supported)
            </div>
            <div style={{ fontSize: '12px', color: '#64748b', marginTop: '4px' }}>
              Runs locally in your browser — your PDF never leaves your device. Scanned PDFs take ~1–2 mins to OCR.
            </div>
            {uploadStatus && (
              <div style={{ marginTop: '10px', fontSize: '13px', fontWeight: 600, color: uploadStatus.type === 'error' ? '#b91c1c' : '#166534', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '4px' }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                  {uploadStatus.type === 'error' && <AlertCircle size={15} />}
                  {uploadStatus.msg}
                </span>
                {uploadStatus.type === 'uploading' && (
                  <div style={{ width: '260px', height: '6px', background: '#cbd5e1', borderRadius: '4px', marginTop: '4px', overflow: 'hidden' }}>
                    <div style={{ width: `${uploadProgress}%`, height: '100%', background: '#2F5597', transition: 'width 0.15s' }} />
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        <div style={styles.kpiGrid}>
          <div style={styles.kpiCard('#eff6ff', '#bfdbfe')}>
            <div style={{ fontSize: '12px', color: '#1e40af', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '6px' }}>
              <Wallet size={15} /> TOTAL CREDITS
            </div>
            <div style={{ fontSize: '22px', fontWeight: 700, color: '#1F3864', marginTop: '6px' }}>{formatINR(stats.totalAmount)}</div>
            <div style={{ fontSize: '12px', color: '#475569' }}>{stats.totalCount} transactions</div>
          </div>
          <div style={styles.kpiCard('#f0fdf4', '#bbf7d0')}>
            <div style={{ fontSize: '12px', color: '#166534', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '6px' }}>
              <TrendingUp size={15} /> SWEEP CREDITS
            </div>
            <div style={{ fontSize: '22px', fontWeight: 700, color: '#166534', marginTop: '6px' }}>{formatINR(stats.sweepAmount)}</div>
            <div style={{ fontSize: '12px', color: '#475569' }}>{stats.sweepCount} entries ({stats.sweepPct.toFixed(1)}%)</div>
          </div>
          <div style={styles.kpiCard('#fffbeb', '#fde68a')}>
            <div style={{ fontSize: '12px', color: '#92400e', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '6px' }}>
              <Layers size={15} /> NON-SWEEP CREDITS
            </div>
            <div style={{ fontSize: '22px', fontWeight: 700, color: '#92400e', marginTop: '6px' }}>{formatINR(stats.nonSweepAmount)}</div>
            <div style={{ fontSize: '12px', color: '#475569' }}>{stats.nonSweepCount} entries ({stats.nonSweepPct.toFixed(1)}%)</div>
          </div>
        </div>

        <div style={styles.tabsBar}>
          {['Summary', 'All Credits', 'Sweep Credits', 'Non-Sweep Credits'].map((tab) => (
            <button key={tab} onClick={() => setActiveTab(tab)} style={styles.tabBtn(activeTab === tab)}>{tab}</button>
          ))}
        </div>

        <div style={styles.tableWrap}>
          {activeTab === 'Summary' ? (
            <>
              <table style={styles.table}>
                <thead>
                  <tr>
                    <th style={styles.colHeader}></th>
                    {['A', 'B', 'C', 'D', 'E'].map((col) => <th key={col} style={styles.colHeader}>{col}</th>)}
                  </tr>
                  <tr>
                    <th style={styles.rowNum}>1</th>
                    <th style={styles.th}>Category</th>
                    <th style={{ ...styles.th, textAlign: 'center' }}>Transaction Count</th>
                    <th style={{ ...styles.th, textAlign: 'right' }}>Total Amount (₹)</th>
                    <th style={{ ...styles.th, textAlign: 'right' }}>% of Total Credit</th>
                    <th style={styles.th}>Notes</th>
                  </tr>
                </thead>
                <tbody>
                  <tr style={{ background: '#E2EFDA' }}>
                    <td style={styles.rowNum}>2</td>
                    <td style={{ ...styles.td, fontWeight: 600, color: '#375623' }}>Sweep Credits</td>
                    <td style={{ ...styles.td, textAlign: 'center' }}>{stats.sweepCount}</td>
                    <td style={{ ...styles.td, textAlign: 'right', fontWeight: 600 }}>{formatINR(stats.sweepAmount)}</td>
                    <td style={{ ...styles.td, textAlign: 'right' }}>{stats.sweepPct.toFixed(1)}%</td>
                    <td style={styles.td}>SWEEP TRF CREDT entries</td>
                  </tr>
                  <tr style={{ background: '#FFF2CC' }}>
                    <td style={styles.rowNum}>3</td>
                    <td style={{ ...styles.td, fontWeight: 600, color: '#7F6000' }}>Non-Sweep Credits</td>
                    <td style={{ ...styles.td, textAlign: 'center' }}>{stats.nonSweepCount}</td>
                    <td style={{ ...styles.td, textAlign: 'right', fontWeight: 600 }}>{formatINR(stats.nonSweepAmount)}</td>
                    <td style={{ ...styles.td, textAlign: 'right' }}>{stats.nonSweepPct.toFixed(1)}%</td>
                    <td style={styles.td}>UPI, IMPS, Cash Deposit, Interest Credit</td>
                  </tr>
                  <tr style={{ background: '#D9E1F2', fontWeight: 700 }}>
                    <td style={styles.rowNum}>4</td>
                    <td style={styles.td}>Total Credits</td>
                    <td style={{ ...styles.td, textAlign: 'center' }}>{stats.totalCount}</td>
                    <td style={{ ...styles.td, textAlign: 'right' }}>{formatINR(stats.totalAmount)}</td>
                    <td style={{ ...styles.td, textAlign: 'right' }}>{stats.totalAmount > 0 ? '100.0%' : '0.0%'}</td>
                    <td style={styles.td}>{selectedMonth === 'ALL' ? 'All months' : getMonthLabel(selectedMonth)}</td>
                  </tr>
                </tbody>
              </table>
              <div style={{ padding: '24px', borderTop: '1px solid #e2e8f0' }}>
                <div style={{ fontWeight: 700, color: '#1F3864', marginBottom: '14px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <BarChart3 size={18} /> Sweep vs Non-Sweep Credits Comparison
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '14px', maxWidth: '700px' }}>
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', fontWeight: 600, marginBottom: '4px' }}>
                      <span style={{ color: '#166534' }}>Sweep Credits</span>
                      <span>{formatINR(stats.sweepAmount)} ({stats.sweepPct.toFixed(1)}%)</span>
                    </div>
                    <div style={{ width: '100%', height: '24px', background: '#e2e8f0', borderRadius: '6px', overflow: 'hidden' }}>
                      <div style={{ width: `${(stats.sweepAmount / maxBar) * 100}%`, height: '100%', background: '#16a34a' }} />
                    </div>
                  </div>
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', fontWeight: 600, marginBottom: '4px' }}>
                      <span style={{ color: '#92400e' }}>Non-Sweep Credits</span>
                      <span>{formatINR(stats.nonSweepAmount)} ({stats.nonSweepPct.toFixed(1)}%)</span>
                    </div>
                    <div style={{ width: '100%', height: '24px', background: '#e2e8f0', borderRadius: '6px', overflow: 'hidden' }}>
                      <div style={{ width: `${(stats.nonSweepAmount / maxBar) * 100}%`, height: '100%', background: '#d97706' }} />
                    </div>
                  </div>
                </div>
              </div>
            </>
          ) : (
            <table style={styles.table}>
              <thead>
                <tr>
                  <th style={styles.colHeader}></th>
                  {['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'].map((col) => <th key={col} style={styles.colHeader}>{col}</th>)}
                </tr>
                <tr>
                  <th style={styles.rowNum}>1</th>
                  <th style={styles.th}>Post Date</th>
                  <th style={styles.th}>Value Date</th>
                  <th style={styles.th}>Description</th>
                  <th style={styles.th}>Cheque No/Ref</th>
                  <th style={{ ...styles.th, textAlign: 'right' }}>Credit (₹)</th>
                  <th style={{ ...styles.th, textAlign: 'right' }}>Balance</th>
                  <th style={{ ...styles.th, textAlign: 'center' }}>Category</th>
                  <th style={{ ...styles.th, textAlign: 'center' }}>Page</th>
                </tr>
              </thead>
              <tbody>
                {currentList.map((row, idx) => (
                  <tr key={row.id} style={{ background: idx % 2 === 1 ? '#f8fafc' : '#fff' }}>
                    <td style={styles.rowNum}>{idx + 2}</td>
                    <td style={{ ...styles.td, whiteSpace: 'nowrap' }}>{row.postDate}</td>
                    <td style={{ ...styles.td, whiteSpace: 'nowrap' }}>{row.valueDate}</td>
                    <td style={{ ...styles.td, minWidth: '260px' }}>{row.description}</td>
                    <td style={{ ...styles.td, textAlign: 'center' }}>{row.ref || '-'}</td>
                    <td style={{ ...styles.td, textAlign: 'right', fontWeight: 600 }}>{formatINR(row.amount)}</td>
                    <td style={{ ...styles.td, textAlign: 'right', whiteSpace: 'nowrap' }}>{row.balance}</td>
                    <td style={{ ...styles.td, textAlign: 'center' }}>
                      <span style={{ padding: '3px 8px', borderRadius: '12px', fontSize: '11px', fontWeight: 700, background: row.category === 'Sweep Credit' ? '#E2EFDA' : '#FFF2CC', color: row.category === 'Sweep Credit' ? '#375623' : '#7F6000' }}>
                        {row.category}
                      </span>
                    </td>
                    <td style={{ ...styles.td, textAlign: 'center' }}>{row.page}</td>
                  </tr>
                ))}
                <tr style={{ background: '#D9E1F2', fontWeight: 700 }}>
                  <td style={styles.rowNum}>{currentList.length + 2}</td>
                  <td style={styles.td} colSpan={4}>TOTAL ({currentList.length} entries)</td>
                  <td style={{ ...styles.td, textAlign: 'right' }}>{formatINR(currentList.reduce((s, t) => s + t.amount, 0))}</td>
                  <td style={styles.td} colSpan={3}></td>
                </tr>
              </tbody>
            </table>
          )}
        </div>

        <div style={{ ...styles.card, marginTop: '20px' }}>
          <h3 style={{ margin: '0 0 10px', color: '#1F3864', display: 'flex', alignItems: 'center', gap: '8px', fontSize: '16px' }}>
            <FileText size={18} /> Extraction Summary & Quick Check
          </h3>
          <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', padding: '10px 14px', borderRadius: '8px', display: 'flex', alignItems: 'center', gap: '8px', fontSize: '14px', fontWeight: 700, color: '#166534' }}>
            <CheckCircle2 size={18} />
            Quick Check: Total Credits ({selectedMonth === 'ALL' ? 'All Months' : getMonthLabel(selectedMonth)}) = {formatINR(stats.totalAmount)} ({stats.totalCount} entries).
          </div>
        </div>
      </div>
    </div>
  );
}
