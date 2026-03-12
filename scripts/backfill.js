#!/usr/bin/env node
require('dotenv').config();
const { backfill } = require('../src/fetchers');
const { daysAgo, today } = require('../src/utils/date-helpers');

const startDate = process.argv[2] || daysAgo(30);
const endDate = process.argv[3] || today();

console.log(`Backfilling from ${startDate} to ${endDate}`);
backfill(startDate, endDate)
  .then(() => process.exit(0))
  .catch(err => {
    console.error('Backfill failed:', err);
    process.exit(1);
  });
