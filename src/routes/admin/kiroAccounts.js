const express = require('express')

const router = express.Router()

// Kiro 账户管理占位路由，后续任务补充具体能力。
router.get('/', (_req, res) => {
  res.json({
    success: true,
    data: []
  })
})

module.exports = router
