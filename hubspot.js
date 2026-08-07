const { ReplitConnectors } = require('@replit/connectors-sdk');
const { HUBSPOT_CHILD_OBJECT_ID, HUBSPOT_HOUSEHOLD_OBJECT_ID } = require('./routing-config');
function safeLogError(params) {
  try { require('./db').logError(params); } catch (e) { console.error('[safeLogError] Failed to log error:', e.message); }
}

const connectors = new ReplitConnectors();

async function hubspotFetch(path, options = {}) {
  const method = options.method || 'GET';
  const fetchOptions = { method };

  if (options.body) {
    fetchOptions.body = options.body;
    fetchOptions.headers = { 'Content-Type': 'application/json' };
  }

  const MAX_ATTEMPTS = 4;
  const BASE_DELAY_MS = 1000;

  let lastError;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    let res;
    try {
      res = await connectors.proxy("hubspot", path, fetchOptions);
    } catch (networkErr) {
      lastError = new Error(`HubSpot API ${method} ${path} → network error: ${networkErr.message}`);
      if (attempt < MAX_ATTEMPTS) {
        const delay = BASE_DELAY_MS * Math.pow(2, attempt - 1);
        console.warn(`[hubspot] Network error on attempt ${attempt}/${MAX_ATTEMPTS}, retrying in ${delay}ms…`);
        await new Promise(r => setTimeout(r, delay));
        continue;
      }
      throw lastError;
    }

    if (!res.ok) {
      const body = await res.text();
      // Only retry on transient server-side errors (5xx); 4xx are permanent client errors
      if (res.status >= 500 && attempt < MAX_ATTEMPTS) {
        const delay = BASE_DELAY_MS * Math.pow(2, attempt - 1);
        console.warn(`[hubspot] ${res.status} on attempt ${attempt}/${MAX_ATTEMPTS} for ${method} ${path}, retrying in ${delay}ms…`);
        lastError = new Error(`HubSpot API ${method} ${path} → ${res.status}: ${body}`);
        await new Promise(r => setTimeout(r, delay));
        continue;
      }
      throw new Error(`HubSpot API ${method} ${path} → ${res.status}: ${body}`);
    }

    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }

  throw lastError;
}

async function searchContactByEmail(email) {
  const data = await hubspotFetch('/crm/v3/objects/contacts/search', {
    method: 'POST',
    body: JSON.stringify({
      filterGroups: [{
        filters: [{ propertyName: 'email', operator: 'EQ', value: email }],
      }],
      properties: ['email', 'firstname', 'lastname', 'phone', 'hubspot_owner_id'],
    }),
  });
  return data.results?.[0] || null;
}

async function searchContactByPhone(phone) {
  const data = await hubspotFetch('/crm/v3/objects/contacts/search', {
    method: 'POST',
    body: JSON.stringify({
      filterGroups: [{
        filters: [{ propertyName: 'phone', operator: 'EQ', value: phone }],
      }],
      properties: ['email', 'firstname', 'lastname', 'phone', 'hubspot_owner_id'],
    }),
  });
  return data.results?.[0] || null;
}

async function createContact({ firstName, lastName, email, phone, ownerId }) {
  const properties = {
    email,
    firstname: firstName || '',
    lastname: lastName || '',
  };
  if (phone) properties.phone = phone;
  if (ownerId) properties.hubspot_owner_id = ownerId;

  const data = await hubspotFetch('/crm/v3/objects/contacts', {
    method: 'POST',
    body: JSON.stringify({ properties }),
  });
  return data;
}

async function updateContact(contactId, properties) {
  const data = await hubspotFetch(`/crm/v3/objects/contacts/${contactId}`, {
    method: 'PATCH',
    body: JSON.stringify({ properties }),
  });
  return data;
}

async function setContactOwner(contactId, ownerId) {
  return updateContact(contactId, { hubspot_owner_id: ownerId });
}

async function searchHouseholdByEmail(email) {
  if (!email) return null;
  try {
    const data = await hubspotFetch(`/crm/v3/objects/${HUBSPOT_HOUSEHOLD_OBJECT_ID}/search`, {
      method: 'POST',
      body: JSON.stringify({
        filterGroups: [{
          filters: [{ propertyName: 'emailaddress', operator: 'EQ', value: email }]
        }],
        properties: ['householdid', 'household_name', 'emailaddress', 'cellnumber', 'zip'],
        limit: 1,
      }),
    });
    return data.results && data.results.length > 0 ? data.results[0] : null;
  } catch (err) {
    console.error('[hubspot] Household search by email failed:', err.message);
    safeLogError({ source: 'hubspot-search-household', errorMessage: err.message, context: { email } });
    return null;
  }
}

async function createHousehold({ householdId, householdName, lastName, email, phone, zip, country, numChildren, ownerId }) {
  const properties = {
    householdid: householdId,
  };
  if (householdName) properties.household_name = householdName;
  if (lastName) properties.familyname = lastName;
  if (email) properties.emailaddress = email;
  if (phone) properties.cellnumber = phone;
  if (zip) properties.zip = zip;
  if (country && !['Usa', 'USA', 'Us'].includes(country)) {
    properties.state___country__if_int_l_ = country;
  }
  if (numChildren) properties.num_children = String(numChildren);
  if (ownerId) properties.hubspot_owner_id = ownerId;

  const data = await hubspotFetch(`/crm/v3/objects/${HUBSPOT_HOUSEHOLD_OBJECT_ID}`, {
    method: 'POST',
    body: JSON.stringify({ properties }),
  });
  return data;
}

async function updateHousehold(householdRecordId, properties) {
  const data = await hubspotFetch(`/crm/v3/objects/${HUBSPOT_HOUSEHOLD_OBJECT_ID}/${householdRecordId}`, {
    method: 'PATCH',
    body: JSON.stringify({ properties }),
  });
  return data;
}

async function createChild({ firstName, lastName, birthDate, gender, interestedYear, budget, sessionLength, age, ownerId }) {
  const childId = `CH_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const fullName = [firstName, lastName].filter(Boolean).join(' ') || '';
  const properties = {
    child_id: childId,
    first_name: fullName,
    child_first_name: firstName || '',
    last_name: lastName || '',
  };
  if (birthDate) properties.dob = birthDate;
  if (age !== undefined && age !== null) properties.age = String(age);
  if (gender) properties.gender = gender.toLowerCase();
  if (budget) properties.budget_per_week = budget;
  if (ownerId) properties.hubspot_owner_id = ownerId;

  const data = await hubspotFetch(`/crm/v3/objects/${HUBSPOT_CHILD_OBJECT_ID}`, {
    method: 'POST',
    body: JSON.stringify({ properties }),
  });
  return data;
}

async function associateObjects(fromObjectType, fromId, toObjectType, toId, associationTypeId, category = 'USER_DEFINED') {
  await hubspotFetch(
    `/crm/v4/objects/${fromObjectType}/${fromId}/associations/${toObjectType}/${toId}`,
    {
      method: 'PUT',
      body: JSON.stringify([{
        associationCategory: category,
        associationTypeId: associationTypeId,
      }]),
    }
  );
}

async function associateChildWithContact(childId, contactId) {
  await associateObjects('contacts', contactId, HUBSPOT_CHILD_OBJECT_ID, childId, 78);
}

async function associateContactWithHousehold(contactId, householdId) {
  await associateObjects('contacts', contactId, HUBSPOT_HOUSEHOLD_OBJECT_ID, householdId, 112);
}

async function associateChildWithHousehold(childId, householdId) {
  await associateObjects(HUBSPOT_CHILD_OBJECT_ID, childId, HUBSPOT_HOUSEHOLD_OBJECT_ID, householdId, 110);
}

async function associateDealWithHousehold(dealId, householdId) {
  await associateObjects('deals', dealId, HUBSPOT_HOUSEHOLD_OBJECT_ID, householdId, 170);
}

async function associateDealWithChild(dealId, childId) {
  await associateObjects('deals', dealId, HUBSPOT_CHILD_OBJECT_ID, childId, 153);
}

async function associateDealWithContact(dealId, contactId) {
  await associateObjects('deals', dealId, 'contacts', contactId, 3, 'HUBSPOT_DEFINED');
}

async function createDeal({ contactId, ownerId, dealName, householdId, childId, year }) {
  const properties = {
    dealname: dealName,
    dealstage: 'appointmentscheduled',
    hubspot_owner_id: ownerId,
    pipeline: 'default',
  };
  if (year) properties.year1 = year;
  if (householdId) properties.associated_household_id = householdId;
  if (childId) properties.associated_child_id = childId;

  const deal = await hubspotFetch('/crm/v3/objects/deals', {
    method: 'POST',
    body: JSON.stringify({ properties }),
  });

  const associationPromises = [];
  if (contactId) associationPromises.push(associateDealWithContact(deal.id, contactId));
  if (householdId) associationPromises.push(associateDealWithHousehold(deal.id, householdId));
  if (childId) associationPromises.push(associateDealWithChild(deal.id, childId));

  await Promise.all(associationPromises);

  return deal;
}

async function getContactDeals(contactId) {
  const data = await hubspotFetch(
    `/crm/v4/objects/contacts/${contactId}/associations/deals`,
    { method: 'GET' }
  );
  return data.results || [];
}

async function getDeal(dealId) {
  const data = await hubspotFetch(`/crm/v3/objects/deals/${dealId}?properties=hubspot_owner_id`, {
    method: 'GET',
  });
  return data;
}

async function getContactHouseholds(contactId) {
  try {
    const data = await hubspotFetch(
      `/crm/v4/objects/contacts/${contactId}/associations/${HUBSPOT_HOUSEHOLD_OBJECT_ID}`,
      { method: 'GET' }
    );
    return data.results || [];
  } catch (err) {
    safeLogError({ source: 'hubspot-get-contact-households', errorMessage: err.message, context: { contactId } });
    return [];
  }
}

async function getHouseholdContacts(householdId) {
  try {
    const data = await hubspotFetch(
      `/crm/v4/objects/${HUBSPOT_HOUSEHOLD_OBJECT_ID}/${householdId}/associations/contacts`,
      { method: 'GET' }
    );
    return data.results || [];
  } catch (err) {
    safeLogError({ source: 'hubspot-get-household-contacts', errorMessage: err.message, context: { householdId } });
    return [];
  }
}

async function createNote(noteBody) {
  const data = await hubspotFetch('/crm/v3/objects/notes', {
    method: 'POST',
    body: JSON.stringify({
      properties: {
        hs_note_body: noteBody,
        hs_timestamp: new Date().toISOString(),
      },
    }),
  });
  return data;
}

async function associateNote(noteId, contactId, householdId, childIds = []) {
  const assocCalls = [];
  if (contactId) assocCalls.push(associateObjects('notes', noteId, 'contacts', contactId, 202, 'HUBSPOT_DEFINED'));
  if (householdId) assocCalls.push(associateObjects('notes', noteId, HUBSPOT_HOUSEHOLD_OBJECT_ID, householdId, 104));
  for (const childId of childIds) {
    assocCalls.push(associateObjects('notes', noteId, HUBSPOT_CHILD_OBJECT_ID, childId, 18));
  }
  await Promise.all(assocCalls);
}

module.exports = {
  searchContactByEmail,
  searchContactByPhone,
  searchHouseholdByEmail,
  createContact,
  updateContact,
  setContactOwner,
  createHousehold,
  updateHousehold,
  createChild,
  associateChildWithContact,
  associateContactWithHousehold,
  associateChildWithHousehold,
  associateDealWithContact,
  associateDealWithHousehold,
  associateDealWithChild,
  createDeal,
  getContactDeals,
  getDeal,
  getContactHouseholds,
  getHouseholdContacts,
  createNote,
  associateNote,
};
