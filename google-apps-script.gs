/**
 * PHARMENTIA R&D CLUB — GOOGLE SHEETS AUTO-SYNC SCRIPT
 * Deploy in Google Sheets signed into: pharmentia.aiktc@gmail.com
 *
 * - Automatically creates a sheet tab titled with each Event Name ("Event Assigned")
 * - Records every enrolled student under that event tab + "All Event Registrations"
 * - Records student club registrations in "Club Members"
 * - Automatically deletes an event's sheet tab & master rows when deleted in admin.html
 * - Renames/updates the event tab & banner when rescheduled in add-event.html
 */

function sanitizeSheetTabName(title) {
  var cleaned = String(title || "General Event")
    .replace(/[\[\]\*\?\/\\:]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) cleaned = "General Event";
  return cleaned.substring(0, 95);
}

function buildBannerText(eventTitle, eventDate, eventTime, venue) {
  return "EVENT ASSIGNED: " + (eventTitle || "Event")
    + (eventDate ? "  |  DATE: " + eventDate : "")
    + (eventTime ? " (" + eventTime + ")" : "")
    + (venue ? "  |  VENUE: " + venue : "");
}

function getOrCreateEventSheet(ss, eventTitle, eventDate, eventTime, venue) {
  var tabName = sanitizeSheetTabName(eventTitle);
  var sheet = ss.getSheetByName(tabName);

  if (!sheet) {
    sheet = ss.insertSheet(tabName);
    var bannerText = buildBannerText(eventTitle, eventDate, eventTime, venue);

    sheet.getRange(1, 1, 1, 11).merge().setValue(bannerText);
    sheet.getRange(1, 1).setFontWeight("bold").setFontSize(11).setBackground("#070d18").setFontColor("#00f0ff");

    var headers = [
      "Pass Code",
      "Timestamp",
      "Full Name",
      "Email",
      "Phone / WhatsApp",
      "College",
      "Academic Year",
      "Student ID / Roll No",
      "Team Name",
      "Teammates",
      "Event Assigned"
    ];
    sheet.appendRow(headers);
    sheet.getRange(2, 1, 1, headers.length).setFontWeight("bold").setBackground("#00f0ff").setFontColor("#030811");
    sheet.setFrozenRows(2);
  }
  return sheet;
}

function getOrCreateMasterEventsSheet(ss) {
  var sheet = ss.getSheetByName("All Event Registrations");
  if (!sheet) {
    sheet = ss.insertSheet("All Event Registrations");
    var headers = [
      "Timestamp",
      "Event Assigned",
      "Pass Code",
      "Full Name",
      "Email",
      "Phone / WhatsApp",
      "College",
      "Academic Year",
      "Student ID",
      "Team Name",
      "Teammates"
    ];
    sheet.appendRow(headers);
    sheet.getRange(1, 1, 1, headers.length).setFontWeight("bold").setBackground("#00ffa3").setFontColor("#030811");
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function getOrCreateMembersSheet(ss) {
  var sheet = ss.getSheetByName("Club Members");
  if (!sheet) {
    sheet = ss.insertSheet("Club Members");
    var headers = [
      "Timestamp",
      "Member Code",
      "Full Name",
      "Email",
      "Phone / WhatsApp",
      "College",
      "Academic Year",
      "Student ID",
      "Research Interest"
    ];
    sheet.appendRow(headers);
    sheet.getRange(1, 1, 1, headers.length).setFontWeight("bold").setBackground("#00f0ff").setFontColor("#030811");
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function deleteEventSheetAndRows(ss, eventTitle) {
  var tabName = sanitizeSheetTabName(eventTitle);
  var targetSheet = ss.getSheetByName(tabName);
  if (targetSheet) {
    // Google Sheets requires at least one sheet tab to remain in the spreadsheet
    if (ss.getSheets().length <= 1) {
      getOrCreateMasterEventsSheet(ss);
    }
    ss.deleteSheet(targetSheet);
  }

  var master = ss.getSheetByName("All Event Registrations");
  if (master && master.getLastRow() >= 2) {
    var values = master.getDataRange().getValues();
    for (var r = values.length - 1; r >= 1; r--) {
      if (String(values[r][1]).trim() === String(eventTitle).trim()) {
        master.deleteRow(r + 1);
      }
    }
  }
}

function renameEventSheetAndBanner(ss, oldTitle, newTitle, eventDate, eventTime, venue) {
  var oldTab = sanitizeSheetTabName(oldTitle);
  var newTab = sanitizeSheetTabName(newTitle);
  var sheet = ss.getSheetByName(oldTab) || ss.getSheetByName(newTab);

  if (!sheet) {
    getOrCreateEventSheet(ss, newTitle, eventDate, eventTime, venue);
    return;
  }

  if (oldTab !== newTab && !ss.getSheetByName(newTab)) {
    sheet.setName(newTab);
  }
  sheet.getRange(1, 1).setValue(buildBannerText(newTitle, eventDate, eventTime, venue));

  // Update "Event Assigned" column in the event tab (col 11) and master tab (col 2)
  if (sheet.getLastRow() >= 3 && oldTitle !== newTitle) {
    var lastRow = sheet.getLastRow();
    var colValues = sheet.getRange(3, 11, lastRow - 2, 1).getValues();
    for (var i = 0; i < colValues.length; i++) {
      colValues[i][0] = newTitle;
    }
    sheet.getRange(3, 11, lastRow - 2, 1).setValues(colValues);
  }

  var master = ss.getSheetByName("All Event Registrations");
  if (master && master.getLastRow() >= 2 && oldTitle !== newTitle) {
    var mVals = master.getDataRange().getValues();
    for (var r = 1; r < mVals.length; r++) {
      if (String(mVals[r][1]).trim() === String(oldTitle).trim()) {
        master.getRange(r + 1, 2).setValue(newTitle);
      }
    }
  }
}

function doPost(e) {
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var data = JSON.parse(e.postData.contents);
    var istTime = new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" });

    if (data.type === "event_created") {
      getOrCreateEventSheet(ss, data.eventTitle, data.eventDate, data.eventTime, data.venue);
      return ContentService.createTextOutput(JSON.stringify({ status: "tab_ready" }))
        .setMimeType(ContentService.MimeType.JSON);
    }

    if (data.type === "event_renamed") {
      renameEventSheetAndBanner(ss, data.oldTitle, data.eventTitle, data.eventDate, data.eventTime, data.venue);
      return ContentService.createTextOutput(JSON.stringify({ status: "event_updated" }))
        .setMimeType(ContentService.MimeType.JSON);
    }

    if (data.type === "event_deleted") {
      deleteEventSheetAndRows(ss, data.eventTitle);
      return ContentService.createTextOutput(JSON.stringify({ status: "event_deleted" }))
        .setMimeType(ContentService.MimeType.JSON);
    }

    if (data.type === "event_registration") {
      var evSheet = getOrCreateEventSheet(ss, data.eventTitle, data.eventDate, data.eventTime, data.venue);
      evSheet.appendRow([
        data.passCode || "",
        istTime,
        data.fullName || "",
        data.email || "",
        data.phone || "",
        data.collegeName || "",
        data.yearOfStudy || "",
        data.studentId || "",
        data.teamName || "",
        data.teamMembers || "",
        data.eventTitle || ""
      ]);

      var master = getOrCreateMasterEventsSheet(ss);
      master.appendRow([
        istTime,
        data.eventTitle || "",
        data.passCode || "",
        data.fullName || "",
        data.email || "",
        data.phone || "",
        data.collegeName || "",
        data.yearOfStudy || "",
        data.studentId || "",
        data.teamName || "",
        data.teamMembers || ""
      ]);

      return ContentService.createTextOutput(JSON.stringify({ status: "event_logged" }))
        .setMimeType(ContentService.MimeType.JSON);
    }

    if (data.type === "club_member") {
      var memSheet = getOrCreateMembersSheet(ss);
      memSheet.appendRow([
        istTime,
        data.memberCode || "",
        data.fullName || "",
        data.email || "",
        data.phone || "",
        data.collegeName || "",
        data.yearOfStudy || "",
        data.studentId || "",
        data.specialization || ""
      ]);

      return ContentService.createTextOutput(JSON.stringify({ status: "member_logged" }))
        .setMimeType(ContentService.MimeType.JSON);
    }

    return ContentService.createTextOutput(JSON.stringify({ status: "ignored" }))
      .setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(JSON.stringify({ status: "error", error: err.toString() }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}
