// KoinDX's pools for every page that needs them: from KoinDX's own server, or from the chain when that server is down.
// (On 2026-12-30 api.koindx.com answered 502 for a day while KoinDX's pools and router on the chain worked fine; a
// visitor without a saved list then only got routes through A Few Pools' own pools.)
// - KoinDX's server gets API_MS to start answering, then BODY_MS for the rest (a slow phone line is not an outage). If it
//   answers with an error it is left alone for DOWN_MS (this tab); after silence, or a failure the browser gives no reason
//   for (an error page without CORS headers looks like that), for SLOW_MS. So no quote or refresh waits for it each time.
// - Then the pools in the list below (and `extra`, the browser's last list) are read from the chain: reserves only,
//   each read with its own deadline, CHAIN_MS for all of them. A pool that could not be read is left out.
// - The list only says which pools exist. It carries no price and no "listed" mark: a token's status still comes from
//   the official list and KoinDX's token list, and the swap page still reads a pair's tokens and reserves, a token's
//   decimals and its code from the chain before it is used, exactly as with KoinDX's own list.
// Read only: it never signs or sends anything. Browser: window.AFPKoindx. Node (tests, the list script): module.exports.
(function (g) {
  'use strict';
  // <list> made by scripts/koindx-list.mjs on 2026-12-30
  const TOKENS = [
    ["1C4pGZS9oBBLs4vCTehGNBa7StXqYFRc16","FR","Frenchie",8],
    ["1DdERbxQte8XCwLQT8KVDyq1NJo5EGhpdg","KOINDX","Koindx Token",8],
    ["17t977jJZ7DYKPQsjqtStbpvmde1DditXW","UP","Liquidity",8],
    ["12Y5vW6gk8GceH53YfRkRre2Rrcsgw7Naq","VHP","Virtual Hash Power",8],
    ["1Ee4FLRyLWEhmhGZzwiRe82yXtJmq5J7yJ","RLE","RL-ENERGY",8],
    ["19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK","KOIN","Koin",8],
    ["15twURbNdh6S7GVXhqVs6MoZAhCfDSdoyd","ETH","Ethereum",8],
    ["1NukkXJRYagDxqCt1RTDixAU7tq343g6Ea","ALIEN","Alienkoin",8],
    ["1BTQCpospHJRA7VAtZ4wvitdcqYCvkwBCD","KCT","Koin Crew Token",8],
    ["19gboDCAUprvxpmyic71Mka5EfWGeCKa6K","RAD","RAD",8],
    ["1HMmpaijocfMvTXDZ6hchQdqDfg2YoFdca","MK","1000",8],
    ["1Mfor8Ym29er1pu3WEDCFLwnjQyTGisiYe","ASS","Acute Sith Saber",8],
    ["1A7ix1dr77wUVD3XtCwbthbysT5LeB1CeG","DRUGS","DARE",8],
    ["1AFMFjbSzpnK58xbwt6cyAnhLF77qm5FeC","EGG","Egg",8],
    ["1KU6cUY3TwYQzTRHakUcviiYmxNepRKkhQ","DGK","Dogekoin",8],
    ["16knKzZ6xD9o6vtzyuFh3Ce1rixVqeYPSP","MDMA","Ecstasy",8],
    ["1LeWGhDVD8g5rGCL4aDegEf9fKyTL1KhsS","KAN","Kanvas",8],
    ["1F81UPvBW4g2jFLU5VuBvoPeZFFHL5fPqQ","BTK","Bitkoin",8],
    ["14MjxccMUZrtBPXnNkuAC5MLtPev2Zsk3N","USDT","Tether USD",8],
    ["15YQgWLr1oNyT6PP2HtDMvku3A23UMMKrR","JESUS","Jesus Koin",8],
    ["1CXt6cUVQ26gRWdXLFPDhL1TvUNR5vp2JB","TITCOIN","Titcoin",8],
    ["1Hwvi2x7CmjH1nFCFfjvsSNjF8y5Wa2eZm","67","SixSeven",8],
    ["1LJm11gNmpMBV2LLTTEW3WYUTFSGXkSQ8w","WINK","Wink",8],
    ["1KroK111wVj8QU3ydFHqPpNyVtfgV8n755","KROK","KroKoin",8],
    ["1MMrHqnC1fXHg6z2jYPz9j4shHZotgtqrD","TATE","TateKOIN",8],
    ["1CUTtwCw6Ux6fXSfx85SFZLtP2gAFt7RdT","METH","Crystal Meth",8],
    ["1Q9o3uTa6L9XMFeUM5yfZyYuyGxn1ai2gx","PUNKSK","PunksKoin",8],
    ["143CLkKmfqa6trCbjxDMKojjeLq2q4RGD8","OGAS","Koin Ogas",8],
    ["1GNkfsZp9ySg314QFVZAAew1VDbjGNZrZP","KG","Koinos Garden",8],
    ["189TkvhzpeRg56EnhysLa5YP9ufvaXTcWn","MARS","ElonKOIN",8],
    ["1H1tWd95HvL2wT25qpXrVMosGdGUNPRFiA","RWA","Real World Assets",8],
    ["15gB7Ys89xXZHutRXbjnkxr8djyzHzknpb","MOON","MoonKOIN",8],
    ["1N8iYrYEJdCVK1rhbqv3qZUzHcpoeKmFnj","vUSDC","Vortex USD Coin",8],
    ["1P1kenScHbRM1wXZZiXPoTAmV6cxVbnRm1","AIKOIN","Koin Agent",8],
    ["16Whd4CDHBxxgZbZMqpjsJ7gdSfBw9Qz5Y","STABLE","Stablekoin",8],
    ["1Gd4EH65yDLHpLtHjxwYmuFQZkEokR911d","JEET","JEET",8],
    ["1PWE5wP75gjXQjJfn157DE1NkD1gFchcuT","UP12","UPNFT-onetwo",8],
    ["1Htbqhoi9ixk1VvvKDhSinD5PcnJvzDSjH","KAS","Kaspa",8],
    ["18KGbsusLPrpj6x3VWwoeSxpMe1dudqBbC","USDS","USD STABLE",8],
    ["1KqhJUNdv3pTwVomjkCPh95Bx1w7WaUHU7","KINU","Koinos Inu",8],
    ["1MvN1jAGQfF4CPAbfQJCztM38ArNSLe9Mq","KURT","kurt",8],
    ["16aD3Ax1kC8WKAsNevAfwyEAzoYL9T7AYs","BALD","Bald Levine",8],
    ["1Nqdt2H1f33JhkJAShiBvCxqecvdgHoCRa","BEAST","Koincity Beast Coin",8],
    ["1MgxkRTXLav3Neq8CCiDnq9wFfhshERh9b","SHIT","Crap",8],
    ["1bTvxaywLrraPzcFRCXZ1rHacLCoV7aS9","ELON","Based Elon",8],
    ["169UynEtFWxuvk2EX6mPphZutYDxy1NAjV","52KPH","52kph Fan Token",8],
    ["1EoGf6wPB632JudW1P12aSByLJdeNajWoU","MEOW","Maine Koon",8],
    ["1LntV8aVpngLCYLTZuHuuevvUZcBhVPegf","GAS","FEEs",8],
    ["18JRrBdnNqQ99faV6sn6Un1MbvU5sZWgzf","RUN","STEALTH",8],
    ["1MKZL78P9yiMUw6QyeDojjok5s4YwBz7Qf","GOLD","Gold Koin",8],
    ["18QwWmiauoon2pt5mshnsLB56wY6VeNbs4","LD","lazy daisy",8],
    ["1FWZWjnzczSt8YmXrKxpSNrpQ42UUPLjzV","DRGN","Slut Dragon",8],
    ["12VoHz41a4HtfiyhTWbg9RXqGMRbYk6pXh","vUSDT","Vortex Tether USD",8],
    ["1KRnT95gSFLox2arT5bAu5GaL5waQBWT4W","SODA","SODA",8],
    ["1Tf1QKv3gVYLjq34yURSHw5ErTYbFjqTG","vETH","Vortex ETH",8],
  ];
  const POOLS = [
    ["1NqLghiFRwkXZR7NBFHHiCJkF5gLHyJap1",3,5],
    ["14U6hjB6mdDj3HtHiT2Cgjmv2TfKmcveXR",5,1],
    ["156dxwshpLoFfcfQLchk8LRYw7WXSjLb1X",5,4],
    ["1MAndwKz7eE73ft5g7TZsuCmJcdNKjBTkn",5,0],
    ["1GNCEaxyBvRBezCwWSdyGjxnHnsYKt5sgm",5,7],
    ["1914pEZsFMmAUJ1BkPgRzhTSn8muxKgRYa",5,2],
    ["1LHSoD7mRrwtXxrJ8dDY9BegThnNKaHptr",5,12],
    ["1Dpvk7PW3kDsbnBVQ5MzTsuBSpnoMRu9Ri",5,6],
    ["1NWB3FLeqZhhWJAwHCtB7kSLUmMKj5vg9D",5,8],
    ["1ETza8mAXgR9WhRe3c7jCXJwazWsL1X5w6",12,2],
    ["1DMSDo8hmZN2Cui6eMM6tKjpjkBCTmrRR4",5,16],
    ["137yyAEod6a3bbBc4JkBneW8zbvebebMXG",10,12],
    ["17Lpjnr3hYwrVmhcARZwYN4rsVh9xdtsp7",12,9],
    ["1MtzjhEq5HGmDqsNt4Wiz3dyiasUMHWRmU",5,11],
    ["1KyqGNCbaQu7Z2sNeMmy8fQ4fyiiS6MD31",10,2],
    ["147VtrwCSKnHSFXZ2HJg7Y9YxmbVFLhamu",5,10],
    ["182HC9L8pznCvUL1z8XgrvRV1HKCuxoE2k",0,12],
    ["1DR8xX185EyEqpNxK5CA1DUpxxuLMsMRmP",5,13],
    ["13z17bKr65aB8hFTRxouKbLp5tb3NSJ6YD",5,22],
    ["1GJjyG2AVk6xcpunEu7qpPrrhFxHXiBtTW",5,14],
    ["1G4jPCTv2kXFhhvwWxfZdDsmmqpZEsKK1Z",5,15],
    ["1GVMPxJNXY5dKKMZfnPKKQSVJQud5bPnaG",5,17],
    ["1NJJCjpySAxWzFsPbXmp3LNRBGRJS8De58",11,12],
    ["1ECc5pphuvW43sxtBULdpGjUheHFVreTo9",8,2],
    ["1M9VoAHN3MdvwHnUotgk8GBVjCnXYepWbk",5,18],
    ["12qeD74yGoqijeRrfvX4bk8vWhXXrhZ2BC",5,19],
    ["14dQkcsDit8mEXvsYeosaVnioqvLWUHre8",5,20],
    ["13UCJdGDHK32v8Q89mwK6r442QczJMZfaA",2,6],
    ["1sU1a1BhRsVWX5bMvZkRM8Kw6HLvjxFFL",10,17],
    ["13yQ4zkUXta9ix9rZ8r1z3qRE3z66Lr3MH",5,21],
    ["15U7F4HB99HKJhh6Ub8PbveG4CimqibZQU",12,19],
    ["13sYWURhDZFBtK6wV9szft4CNjQvKADfUs",30,2],
    ["1FwrJ1Dj5ynHmc8Q2dvrWsR5h559uor2MG",5,23],
    ["1BAk4FkkP2KDcbgpKj8mVpcrdcfuSP8Jgr",24,12],
    ["16YtXJFtsDH7tDyTgk1VXLVh8S3LtSaLoy",9,2],
    ["13EXWoVirffX6Eix1w6JoMg5S3MBzMG8tx",5,25],
    ["1qVrW3zDX5rrFUY5Vu2oCHmLL9QxnChya",24,10],
    ["1Lr6tR7pdbPmv9sYVZz3ZgareBCgRbqaXj",17,12],
    ["19WD9VqpcESF3fVsh2BH1c43N9N21cPR8n",26,12],
    ["16Cx3Aopp7A743Vh1doyoepbiaHwR66prz",5,27],
    ["1Bm9nGrjBo9MdSA5w26QmrdrJ1XBqBL6o3",5,34],
    ["16A1czzMpzXjeBS4oTL1EkVpAPU5nDqD3z",0,2],
    ["15Xs71ZP5cXzNgD2G5rqwVwZrtMALq4dAF",5,33],
    ["1K5jcPuQ7Jj4tf35jctRyZF7HFNqrETYHh",5,28],
    ["1F6h7jg8Xmo8YzgE2Db6PsUTqFA27a6TNL",4,2],
    ["16BXc96qR5TsrPuteuZrByG1JBimmVfUnh",5,29],
    ["1DPyQWDBjpLR1Mac5eW36bPByqSmNUxZao",5,9],
    ["1GmfaKg7vavtN8r5rrBkbC3LPUtW6dCdj1",17,2],
    ["12kzkBNgX9bq5soSpL6W6tdYwtXgz7LxTM",5,31],
    ["1P9WNoUamaA5kspSRWjhE1wUs2WoEZaTsX",5,24],
    ["1JBMkbDUFNjkHWbCAKHHXRrbRhUJNErTq3",32,38],
    ["1EsdzPAYKwsRYyoANLrR9H24pkkSaqeuM2",1,2],
    ["14LUM52D256pnyUGGdLn28aRFmjUhfSywN",37,2],
    ["1AYr3biaKm6kZG3YNMN2EJmpHzQ61LFv5Y",10,1],
    ["1Gjxvtg8VxfVNSJeDAaDRd7CueCewvknXB",5,39],
    ["1H5rSNWHJfWrad18JYp1fMmzf4k42qFmiE",16,2],
    ["1DPPaHoaP5BsxEnm6DmWR2gT2b3E5Wozo3",35,12],
    ["1BPs63m6ewu3gHN8arivzSy1bptudJTTwA",36,2],
    ["1CgMX7bQ1mJcrtWGmdewgcJd84q1r3EWJb",42,38],
    ["19mahEn6nU1u8zZk8FzshK2dxbGLHtuDW1",5,40],
    ["17wcFFd6DunNZwjSsEnxBFgG39ULftjLvo",1,12],
    ["1QKm21TmdDso1hUkebw5apMFLDtcRLuJV",24,19],
    ["1PXvTWdk9eugEMKmSNUuphrqrL2urRp3mn",5,43],
    ["1JmQXWjHB8GrrsgG9LVEqZ8CnpxiFG6GZp",3,12],
    ["18rDBYSzQx4smeXMrRy8EY5CRtV8trsbVB",43,24],
    ["1EJt7ePgEah424GqSmUBtCoUVEpN1zVoZ8",5,41],
    ["19Ej3L5yJsMBibicjkhX53uzwVwQc2SL3d",13,12],
    ["1EG7yt8xhjn2Mo6wDKt8XC1q9jZPETMaUM",26,24],
    ["1AhuBF1anWadTSM6KVtzgCbf6YHhf2XLiU",46,2],
    ["142fi3rny4wL1VSWx3mMxEYkgMZeAqg598",7,11],
    ["17TCL31ofYoFXPkuMFY7CLd4V1XUKPYTRp",5,42],
    ["1L61hNHckZWE8xnRGVNLM8paogeuLqKgdR",5,26],
    ["1DYEXsnfkKGNzbVLX28kHVT8jnf9B2SHWu",7,12],
    ["1LrTPHEG1EcmjvxC1STvyrpwvR1tB1rjMn",8,12],
    ["1EEydZQc3hLhC45GZx524kjDAJXgvZRrAN",5,47],
    ["17XM3xQqQJvRysJKzdMivNMtpcHgFJiSC9",10,19],
    ["1AuatHj3td32SrojyzEbFGhGrVsYkCaFAh",5,46],
    ["19ygpmxRiM9zU7yiVc9wnbtHEK4Aa6s2gL",5,32],
    ["19KW18sREgQ8LzRZCQghxaMFr6TCE4NBcC",43,2],
    ["1PxumXqS8pVn4ycwfVvjj7ogKe2uXq23Bq",5,44],
    ["14BmHreBnVnn34gsKuEs8qLuAsQe3MnfFg",12,29],
    ["1H2VjkqGqNYY6KVLCtWdjJLidr6Ahogbgh",25,12],
    ["14d35uK8YmY5UTuvXVxEJkUUHb8oX8BZBo",5,45],
    ["1A2LTLJupXkMCMxpmTbThAuSLLcWXoDfmR",5,30],
    ["1GaAhEQZatC6wEVpG4JPfgPYpTWUM7wtA1",10,0],
    ["1BL6yABrUnV9NscbVQ8Xf5SGM4pzaurgZ1",10,25],
    ["17DWgPegaf85gr52aXSoVTvbUZKZWkdxsZ",2,45],
    ["18fJbMSKAzFAQ27DnwGCQD5Ao8AyP651iH",11,19],
    ["17TBtxEWnP1NDkCmQEt6YXdGJN8hi1HkRU",5,37],
    ["1EwHRwBpQ1PAuYRz92P1TWkfZ4ik1nNnhP",38,52],
    ["1Jkm1qGveghpL19bWxXYJYNc7pJtfhNj8M",22,12],
    ["1CcJ8QanTcVgp2sB1TyVTNk2iyhjfqTqou",26,10],
    ["19xeQanhCygKbs61R8wcGCGvaan8HWAkFX",3,10],
    ["18WYSztfCKx1gfKxqg52WhMXZDvSYcv9TQ",10,13],
    ["13VZ1cp5BsDC9g18ftBtagEWVTqpbvC6Bt",10,35],
    ["16cXwoLPgzNqN27qQTmwYJ42Z1EbQNDw3p",12,31],
    ["12M1NvANNth7pY1BxueVgGzr7mMJ3HZRkq",11,10],
    ["16KUh6Jc3mkhE4Jq88rJq8PYWd2nReUyj",26,2],
    ["13axcEQPVzTiSqgRLc5SwLnM5CmhDJsTXF",40,10],
    ["1L8pPs1zXcbeRpDDrwHMQP1HtfptRC5dHF",43,10],
    ["1PWto4ZxqG9HMiBLzesRUiBULuzosKexsg",5,54],
    ["1EoXAUi9agdzPC7aLbRWZP5zQick5SW8Qy",21,12],
    ["1GG35VoErC4vRoxYB28Ud5SUJhz1nKEbER",12,48],
    ["12NtTdMuYCBMmBCPYCxbGYkhBZ5PgKE747",23,2],
    ["1LGufGQCDKAgfvyj3Cn4WRWFYZaLHF9wgC",12,15],
    ["1E8AjPZxKLJGFouXtNNkPcYxAgsTh4AUTN",5,52],
    ["1Je8zmV4B4zVpCNbiE5DpLomuX3xADYSKJ",40,12],
    ["1GKnpyP9vw4LbRNRBhYHE5uvnFif9KsiZB",7,10],
    ["1F7fHvySWr1deYC59k5uGoroiTTpRb3jgf",48,2],
    ["15UG8W1TKtRdXpM8nfQKZzAE8BpitcnHJF",24,2],
    ["1N98ZeKeobFiNv14jepqntB8ZZi8kpFPo4",54,38],
    ["15vctmEfnHAsuuRLVzSZ6Nu9WDbHoCm9uT",12,18],
    ["12jFeojsZTUUhWGQ81KicfH6xXFzhnd7rV",24,13],
    ["1FVfqsysg2CrmTJU82RBgJa8CuoaAbUyWT",49,12],
    ["1NX7QQF1CYsipajH1seZJDm1eXoxqv3grq",5,48],
    ["1Ex6RG3YBYaeWm4wb6BTc2vgYHjBLqEVvM",5,50],
    ["1DY76oovSbP7HQ8rGY9wge2KYKeVes3a7u",5,35],
    ["1HvKCdSrCFqJTRbg1DjtZ36xS7p97X3n67",24,17],
    ["1PdbUNgKRZBzqGVco92RAKDJWXbWqjwA2Z",32,52],
    ["1EWKAKrDSUUrag61j3sSGXgGt4qVDWiAdD",26,30],
    ["1BRBh1ZzQbwSJSL4SuciE99KdbQyoZUyi4",26,17],
    ["1AD8BeLsTQLUrnM4nyARqfaNNcRZ8QpmFu",49,10],
    ["14f4TxUicjvCnBTdjbX2t1zt6EXTwAzts5",0,29],
    ["1HnF21BWgVoih5b4kAAvxLt1kFhjZtaoB3",9,19],
    ["1GA9cdqE4R7RVNhpCggZTirEKV6QohFFb2",40,25],
    ["1J8tc9k4CG4vj5TQD637Jb3w6ufEDKL5Wu",24,46],
    ["12PZg956kLtgjR9kQ1Q21LApYPekn6oT46",35,2],
    ["1B6YTRpemfGYv2f6sk1vtPFqgmfYtp2vUQ",10,8],
    ["1NSw3nsKHPu3km7u6y7o1a34q9h9qiAiqj",5,49],
    ["1APnRWscAuNwNaKZn32fZSXBjyza28VhFp",40,19],
    ["1MK8pPjZSEnwUkxgeUtSz7pnNrBwGRG3uC",24,0],
    ["1JsDEAKHgidYzdhRPPWnHyhjD3u1wcgNG2",20,12],
    ["1FcatRoaw1u7VQjdmxtCDyhrdHnDD3S8Rx",17,0],
    ["1Esmp3Zb6iv3kuVvpzAEqEP55eHNQWzboa",46,0],
    ["1MYEx1o2iUzJBpdWzCfD8PUt5KbgtTB6jA",5,51],
    ["1EqAGpDMaoFcCvmwwhBKhAdY345sdaf1q2",14,2],
    ["1MMM3xJ89mpRiP1VaXizQkoPMSVrBjUebY",10,46],
    ["1Vbpv19T2d9qxkpHaHEdTLRushNuJL2Bk",12,27],
    ["1EMK7pDCtYNqWz96NXo4jjDUAGSNM7dBku",2,19],
    ["1Q91nHHaBGtiqyRrfzKNBUYvqhLAPXjXCe",10,51],
    ["1H6VTzbwKziWpmaF95XF1nPivvEUnHNQyc",3,11],
    ["1zDKzSCHWRBMPnyLjGc7dGjYd8JpU7k6u",40,43],
    ["15VWTgmLW5wd91sBnY348UWyvYML259uPN",40,13],
    ["15DpdJaPqZjmDmbWsCRVMCwU7hKP4VokWG",5,53],
  ];
  // </list>
  const API = 'https://api.koindx.com/v2/pairs?pageSize=100&page=';
  const NODES = ['https://api.koinos.io', 'https://api.koinosblocks.com'];
  const API_MS = 5000, BODY_MS = 5000, SLOW_MS = 60e3, READ_MS = 4000, CHAIN_MS = 10000, DOWN_MS = 5 * 60e3, FRESH_MS = 60e3, PARALLEL = 8, MAX_EXTRA = 200, FIRST = 48;
  const DOWN_KEY = 'afp-kdx-down';
  const isAddr = a => typeof a === 'string' && /^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(a);
  const KOIN = '19GYjDBVXU7keLbYvMLazsGQn3GTWHjHkK', VHP = '12Y5vW6gk8GceH53YfRkRre2Rrcsgw7Naq';
  const norm = id => (id === 'koin' ? KOIN : id === 'vhp' ? VHP : id);

  // protobuf and base64, as the other pages read contract answers
  function bytes(s) {
    const t = String(s || '').replace(/-/g, '+').replace(/_/g, '/');
    return Uint8Array.from(atob(t), c => c.charCodeAt(0));
  }
  function pb(buf) {
    const o = {}; let i = 0;
    const vr = () => { let r = 0n, s = 0n, b; do { if (i >= buf.length) throw new Error('cut short'); b = buf[i++]; r |= BigInt(b & 127) << s; s += 7n; } while (b & 128); return r; };
    while (i < buf.length) { const k = Number(vr()), f = k >> 3, t = k & 7; if (t === 0) o[f] = vr(); else if (t === 2) { const l = Number(vr()); o[f] = buf.slice(i, i + l); i += l; } else break; }
    return o;
  }

  // one JSON request that always ends: the deadline covers the answer's body too, and does not count on fetch obeying it
  // (bodyMs, optional: a fresh deadline for the body once the server has started a good answer)
  async function getJson(url, opts, ms, f, bodyMs) {
    const ctl = new AbortController();
    let timer, arm;
    const late = new Promise((_, no) => { arm = t => { clearTimeout(timer); timer = setTimeout(() => { no(new Error('no answer in time')); ctl.abort(); }, t); }; arm(ms); });
    const ask = (async () => {
      const r = await (f || g.fetch)(url, { ...opts, signal: ctl.signal });
      if (r.ok === false) throw Object.assign(new Error('HTTP ' + r.status), { answered: true });
      if (bodyMs) arm(bodyMs);
      return r.json();
    })();
    ask.catch(() => {}); // a late failure after the deadline is not an unhandled error
    try { return await Promise.race([ask, late]); } finally { clearTimeout(timer); }
  }

  // ---------- KoinDX's server ----------
  let downAt = 0, leaving = false; // downAt: when it may be asked again
  try { g.addEventListener('pagehide', () => { leaving = true; }); g.addEventListener('pageshow', () => { leaving = false; }); } catch (e) {}
  const store = () => { try { return g.sessionStorage || null; } catch (e) { return null; } };
  function isDown() {
    let t = downAt;
    try { const s = store(); t = Math.max(t, Number(s && s.getItem(DOWN_KEY)) || 0); } catch (e) {}
    const left = t - Date.now();
    return left > 0 && left <= DOWN_MS;
  }
  function setDown(on, err) {
    // the visitor's own connection is gone, or the page is being left (which cancels the request): says nothing about KoinDX
    if (on && (leaving || (g.navigator && g.navigator.onLine === false))) return;
    downAt = on ? Date.now() + (err && err.answered ? DOWN_MS : SLOW_MS) : 0;
    try { const s = store(); if (s) { if (on) s.setItem(DOWN_KEY, String(downAt)); else s.removeItem(DOWN_KEY); } } catch (e) {}
  }
  // KoinDX's whole list. An empty or odd answer is a failure: it must never look like "no pools".
  async function fromApi(f) {
    const page = async pg => {
      const j = await getJson(API + pg, {}, API_MS, f, BODY_MS);
      if (!j || !Array.isArray(j.result)) throw Object.assign(new Error('not a pool list'), { answered: true });
      return j.result;
    };
    const all = []; let more = true;
    // the first 3 pages at the same time (KoinDX's whole list fits today), more one by one only if they are full
    const first = [1, 2, 3].map(pg => page(pg).then(r => ({ r }), e => ({ e })));
    for (const x0 of first) { if (!more) break; const x = await x0; if (x.e) throw x.e; all.push(...x.r); if (x.r.length < 100) more = false; }
    for (let pg = 4; more && pg < 12; pg++) { const r = await page(pg); all.push(...r); if (r.length < 100) more = false; }
    const ok = all.filter(p => p && typeof p.id === 'string' && p.token0 && p.token1 && typeof p.token0.id === 'string' && typeof p.token1.id === 'string');
    if (!ok.length) throw Object.assign(new Error('an empty pool list'), { answered: true });
    return ok;
  }

  // ---------- the chain ----------
  const tokenOf = i => ({ id: TOKENS[i][0], symbol: TOKENS[i][1], name: TOKENS[i][2], decimals: TOKENS[i][3] });
  const known = () => POOLS.map(([id, a, b]) => ({ id, token0: tokenOf(a), token1: tokenOf(b) }));
  // pools of an earlier KoinDX list that the list above does not have (a pool opened since). Only well-formed ones.
  function extras(list) {
    const have = new Set(POOLS.map(p => p[0])), out = [];
    const tok = t => {
      const id = t && norm(t.id), dec = Number(t && t.decimals);
      if (!isAddr(id) || !Number.isInteger(dec) || dec < 0 || dec > 18 || t.decimals === '' || t.decimals === null) return null;
      return { id, symbol: String(t.symbol || ''), name: String(t.name || ''), decimals: dec };
    };
    for (const p of Array.isArray(list) ? list : []) {
      if (out.length >= MAX_EXTRA) break;
      if (!p || !isAddr(p.id) || have.has(p.id)) continue;
      const a = tok(p.token0), b = tok(p.token1);
      if (!a || !b || a.id === b.id) continue;
      have.add(p.id); out.push({ id: p.id, token0: a, token1: b });
    }
    return out;
  }
  async function fromChain(extra, f, first) {
    const todo = [...known(), ...extras(extra)], end = Date.now() + CHAIN_MS, got = [], read = new Set();
    let next = 0, done = 0;
    // half of the workers start at each node, so neither gets too many requests at once; a failed read tries the other
    const worker = async w => {
      while (next < todo.length) {
        const p = todo[next++];
        for (let k = 0; k < NODES.length; k++) {
          const left = end - Date.now(); if (left <= 0) return;
          try {
            const body = JSON.stringify({ id: 1, jsonrpc: '2.0', method: 'chain.read_contract', params: { contract_id: p.id, entry_point: 0x6d0c5abf, args: '' } });
            const j = await getJson(NODES[(w + k) % NODES.length], { method: 'POST', body }, Math.min(READ_MS, left), f);
            if (!j || !j.result) throw new Error('no answer');
            const d = pb(bytes(j.result.result)), r0 = d[2], r1 = d[3];
            read.add(p.id);
            if (typeof r0 === 'bigint' && typeof r1 === 'bigint' && r0 > 0n && r1 > 0n) got.push({ ...p, reserve0: String(Number(r0) / 10 ** p.token0.decimals), reserve1: String(Number(r1) / 10 ** p.token1.decimals) });
            break;
          } catch (e) { /* the other node, then left out */ }
        }
        // the list is sorted by size: the biggest pools are handed over at once, so the swap box can start with them
        if (++done === FIRST && first && got.length) try { first(value(got)); } catch (e) { console.warn('KoinDX pools', e); }
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, (_, w) => worker(w)));
    if (!got.length) throw new Error('no KoinDX pool could be read from the chain');
    return { pairs: value(got), unread: todo.filter(p => !read.has(p.id)).map(p => p.id) };
  }
  // Each pool's size, which KoinDX's server gave in dollars (reserveUSD): here in KOIN from the reserves just read
  // (js/koin-value.js), and in dollars only when KOIN has a trustworthy dollar price (js/koinprice.js), else 0 = unknown.
  function value(list) {
    const V = g.KoinValue, P = g.KoinPrice;
    const rows = list.map(p => ({ id: p.id, a: p.token0.id, b: p.token1.id, ra: +p.reserve0, rb: +p.reserve1, venue: 'KoinDX' }));
    const px = V ? V.prices(rows, KOIN) : null, k = P ? P.fromPools(rows) : null, usd = k && k.price > 0 ? k.price : 0;
    return list.map((p, i) => {
      const koin = (px && V.poolKoin(px, rows[i]).koin) || 0;
      return { ...p, koin, reserveUSD: String(koin * usd) };
    });
  }

  // ---------- for the pages ----------
  // { pairs, src: 'koindx' | 'chain' }: pairs as KoinDX's server lists them (token0/token1/reserve0/reserve1/reserveUSD),
  // plus `koin` (the pool's size in KOIN) and `unread` (ids no node answered for) from the chain. Asks at most once at a time. Throws when both fail.
  let running = null, last = null;
  // first(pairs), optional: called once with the biggest pools while the rest is still being read from the chain.
  function pairs({ extra = [], first, fetch: f } = {}) {
    if (running) return running;
    running = (async () => {
      if (!isDown()) {
        try { const all = await fromApi(f); setDown(false); last = null; return { pairs: all, src: 'koindx' }; }
        catch (e) { setDown(true, e); console.warn(`KoinDX's server: ${e && e.message}. Its pools are read from the chain instead.`); }
      }
      if (last && Date.now() - last.at < FRESH_MS) return last.res;
      const res = { ...(await fromChain(extra, f, first)), src: 'chain' };
      last = { at: Date.now(), res };
      return res;
    })().finally(() => { running = null; });
    return running;
  }
  // only which pools exist and their token names (the Holders page labels): no reserves, so no chain reads
  async function names({ fetch: f } = {}) {
    if (!isDown()) { try { const all = await fromApi(f); setDown(false); return all; } catch (e) { setDown(true, e); } }
    return known();
  }
  const api = { pairs, names, known, fromApi, pb, bytes, forget: () => { setDown(false); last = null; }, API_MS, CHAIN_MS, DOWN_MS, SLOW_MS };
  g.AFPKoindx = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
